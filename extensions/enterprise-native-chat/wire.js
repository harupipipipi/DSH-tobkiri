// Pure translation. No SDK initialization, credentials, fetch, environment
// variables, filesystem lookup, generic URL handling or fallback provider.
const IBM = new Map([
  ['us-south', 'https://us-south.ml.cloud.ibm.com'],
  ['eu-de', 'https://eu-de.ml.cloud.ibm.com'],
  ['jp-tok', 'https://jp-tok.ml.cloud.ibm.com'],
])
const OCI = new Map([['us-chicago-1', 'https://inference.generativeai.us-chicago-1.oci.oraclecloud.com']])
const keys = ['service', 'account', 'region', 'scope', 'scopeId', 'kind', 'target', 'alias', 'sessionId', 'stream']
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const id = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/

export class BoundaryError extends Error {}
export function reject(code) { throw new BoundaryError(code) }
const requireThat = (ok, code = 'INVALID_CONFIG') => { if (!ok) reject(code) }

export function selection(s) {
  requireThat(s && Object.getPrototypeOf(s) === Object.prototype && Reflect.ownKeys(s).length === keys.length &&
    Object.keys(s).length === keys.length)
  for (const k of keys) {
    const value = Object.getOwnPropertyDescriptor(s,k)?.value
    requireThat(k === 'stream' ? typeof value === 'boolean' : typeof value === 'string')
  }
  requireThat(id.test(s.account) && id.test(s.alias) && id.test(s.sessionId))
  const ibm = s.service === 'watsonx'
  requireThat(ibm || s.service === 'oci')
  const origin = (ibm ? IBM : OCI).get(s.region)
  requireThat(origin, 'REGION')
  if (ibm) {
    requireThat(['project','space'].includes(s.scope) && uuid.test(s.scopeId))
    if (s.kind === 'model') requireThat(/^[a-zA-Z0-9][\w.-]{0,79}\/[a-zA-Z0-9][\w.-]{0,127}$/.test(s.target))
    else requireThat(s.kind === 'deployment' && s.scope === 'space' && uuid.test(s.target))
  } else {
    requireThat(s.scope === 'compartment' && /^ocid1\.compartment\.oc1\.\.[a-z0-9]{1,160}$/.test(s.scopeId))
    if (s.kind === 'model') requireThat(id.test(s.target) && !s.target.startsWith('ocid1.'))
    else {
      requireThat(s.kind === 'endpoint' && /^ocid1\.generativeaiendpoint\.oc1\.[a-z0-9-]+\.[a-z0-9]{1,160}$/.test(s.target))
      requireThat(s.target.split('.')[3] === s.region,'REGION')
    }
  }
  return Object.freeze({ ...s, origin, provider: ibm ? 'tobkiri-watsonx-native' : 'tobkiri-oci-native' })
}

function frozen(value) {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) frozen(v)
    Object.freeze(value)
  }
  return value
}

function textMessages(options, ibm) {
  const list = []
  let bytes = 0
  function add(role, text) {
    requireThat(typeof text === 'string' && text.length > 0, 'UNSUPPORTED_CONTENT')
    bytes += Buffer.byteLength(text)
    requireThat(bytes <= 256 * 1024, 'INVALID_REQUEST')
    if (ibm) list.push({ role, content:text })
    else list.push({ role:role.toUpperCase(), content:[{ type:'TEXT', text }] })
  }
  if (options.system !== undefined) add('system',options.system)
  requireThat(Array.isArray(options.messages) && options.messages.length <= 256, 'INVALID_REQUEST')
  for (const m of options.messages) {
    requireThat(['user','assistant'].includes(m?.role) || (m?.role === 'system' && list.length === 0), 'UNSUPPORTED_CONTENT')
    requireThat(Array.isArray(m.content) && m.content.length === 1 && m.content[0]?.type === 'text', 'UNSUPPORTED_CONTENT')
    add(m.role,m.content[0].text)
  }
  requireThat(options.messages.at(-1)?.role === 'user', 'INVALID_REQUEST')
  return list
}

export function build(route, options, attribution) {
  requireThat(options.provider === route.provider && options.model === route.alias &&
    options.sessionId === route.sessionId && options.purpose === undefined, 'AUTH')
  requireThat((options.tools === undefined || (Array.isArray(options.tools) && !options.tools.length)) &&
    options.toolHistory === undefined && options.stop === undefined && options.reasoningEffort === undefined,
    'UNSUPPORTED_OPTION')
  const max = options.maxTokens === undefined ? 1024 : options.maxTokens
  requireThat(Number.isSafeInteger(max) && max >= 1 && max <= 8192, 'INVALID_REQUEST')
  const t = options.temperature
  requireThat(t === undefined || (Number.isFinite(t) && t >= 0 && t <= 1), 'INVALID_REQUEST')
  const ibm = route.service === 'watsonx'
  const messages = textMessages(options,ibm)
  const { origin, stream, target, kind, scopeId } = route
  const headers = { ...attribution, 'content-type':'application/json',
    accept:stream ? 'text/event-stream' : 'application/json' }
  if (ibm) {
    const path = '/ml/v1/' + (kind === 'deployment' ? 'deployments/' + target + '/' : '') +
      'text/chat' + (stream ? '_stream' : '') + '?version=2024-03-14'
    // The IBM deployment URL already identifies the resource. Space ownership
    // must be established by the selecting host, not by an invented body field.
    const body = { messages, max_tokens:max }
    if (kind === 'model') {
      body.model_id = target
      body[route.scope === 'project' ? 'project_id' : 'space_id'] = scopeId
    }
    if (t !== undefined) body.temperature = t
    return frozen({ origin, path, method:'POST', headers, body })
  }
  const servingMode = kind === 'model'
    ? { servingType:'ON_DEMAND', modelId:target }
    : { servingType:'DEDICATED', endpointId:target }
  const chatRequest = { apiFormat:'GENERIC', messages, isStream:stream, maxTokens:max }
  if (t !== undefined) chatRequest.temperature = t
  return frozen({ origin, path:'/20231130/actions/chat', method:'POST', headers,
    body:{ compartmentId:scopeId, servingMode, chatRequest } })
}
