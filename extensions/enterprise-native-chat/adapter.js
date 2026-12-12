import { LlmAdapter, LlmError, attributionHeaders, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { selection, build, reject, BoundaryError } from './wire.js'
import { decoder } from './response.js'

const retry = resolveRetryPolicy({ mode:'normal', maxRetries:0 }, 'enterprise-native-chat')
const explanations = new Map([
  ['REGION','The selected service region or regional endpoint is not enabled.'],
  ['INVALID_CONFIG','Native chat selection is incomplete or unsupported.'],
  ['AUTH','Native chat authorization is missing, denied or expired.'],
  ['QUOTA','The selected service quota was reached.'],
  ['RATE_LIMIT','The selected service is rate limited.'],
  ['TIMEOUT','Native chat timed out.'],
  ['ABORTED','Native chat cancelled.'],
  ['INVALID_REQUEST','The native request is outside supported limits.'],
  ['UNSUPPORTED_CONTENT','Only text-only conversations are supported.'],
  ['UNSUPPORTED_OPTION','The connection does not support these request options.'],
  ['INVALID_RESPONSE','The service response was incomplete or unsupported.'],
  ['UNKNOWN_MODEL','The model is not bound to this connection.'],
  ['HTTP_404','The resource is unavailable or inaccessible.'],
  ['TRANSPORT','The native chat transport failed.'],
])

// Do not propagate SDK exceptions, causes, headers, payloads or caller-supplied
// cancellation reasons into DSH diagnostics. Do not infer region from 404.
function failure(code) {
  if (!explanations.has(code)) code = 'TRANSPORT'
  if (code === 'REGION') return LlmError.fromFailure({ code:'NATIVE_REGION_NOT_ENABLED', message:explanations.get(code) })
  return new LlmError(explanations.get(code), code)
}

function classify(error) {
  if (error instanceof BoundaryError) return error.message
  const code = error?.result?.errors?.[0]?.code ?? error?.serviceCode ?? error?.code
  const status = error?.statusCode ?? error?.status
  if (code === 'QuotaExceeded' || code === 'token_quota_reached') return 'QUOTA'
  if (status === 401 || status === 403 || code === 'NotAuthenticated') return 'AUTH'
  if (status === 404) return 'HTTP_404'
  if (status === 429 || code === 'TooManyRequests') return 'RATE_LIMIT'
  if (status === 408 || status === 504 || code === 'ETIMEDOUT' || error?.name === 'TimeoutError') return 'TIMEOUT'
  return 'TRANSPORT'
}

async function bound(promise, signal) {
  const stopped = Promise.withResolvers()
  const abort = () => stopped.reject(new BoundaryError('ABORTED'))
  signal.addEventListener('abort',abort,{once:true})
  if (signal.aborted) abort()
  try { return await Promise.race([promise,stopped.promise]) }
  finally { signal.removeEventListener('abort',abort) }
}

// A trusted host supplies one immutable grant per approved account, region,
// scope, model and conversation generation. There is no ambient client, default
// credential, route discovery, automatic registration, or URL override.
export class NativeChatAdapter extends LlmAdapter {
  #current
  #grant
  #route
  #lease
  #retired = false

  constructor(current) {
    super()
    try {
      this.#current = current
      const grant = this.#grant = current()
      if (!Object.isFrozen(grant) || !Object.isFrozen(grant.selection) ||
          !(grant.signal instanceof AbortSignal) || !Number.isSafeInteger(grant.expiresAtMs) ||
          typeof grant.consume !== 'function') reject('INVALID_CONFIG')
      this.#route = selection(grant.selection)
      const method = this.#route.service === 'watsonx' ? 'iamClient' : 'signedOciChat'
      if (typeof grant[method] !== 'function') reject('INVALID_CONFIG')
    } catch (error) {
      throw failure(error instanceof BoundaryError ? error.message : 'INVALID_CONFIG')
    }
  }

  get provider() { return this.#route.provider }
  providerRetryPolicy() { return retry }

  #live() {
    const grant = this.#grant
    if (this.#retired) return false
    try {
      if (!grant.signal.aborted && grant.expiresAtMs > Date.now() && this.#current() === grant) return true
    } catch { /* losing the authority source retires this binding too */ }
    this.#retired = true
    this.#lease = undefined
    return false
  }

  async resolveModel(provider, model, signal) {
    if (signal?.aborted) throw failure('ABORTED')
    if (!this.#live()) throw failure('AUTH')
    if (provider !== this.provider || model !== this.#route.alias) throw failure('UNKNOWN_MODEL')
    // An exact route, not a discovery/catalog claim. No cloud IDs or locations.
    return {provider, id:model, name:model}
  }

  async *stream(options) {
    const grant = this.#grant
    const route = this.#route
    const timeout = AbortSignal.timeout(Math.min(30000,Math.max(0,grant.expiresAtMs - Date.now())))
    const local = new AbortController()
    const signal = AbortSignal.any([local.signal,grant.signal,timeout,...(options.signal ? [options.signal] : [])])
    const check = () => {
      if (!this.#live()) reject('AUTH')
      if (signal.aborted) reject('ABORTED')
    }
    let iterator
    try {
      check()
      const request = build(route,options,attributionHeaders())
      // The trusted host must atomically match and consume one explicit approval
      // for this exact immutable projection. Never reuse an approval on retry.
      if (grant.consume(request) !== true) reject('AUTH')
      check()
      let response
      if (route.service === 'watsonx') {
        // The host supplies a client bound to an IAM lease. We never see a token.
        if (!this.#lease || this.#lease.expiresAtMs <= Date.now() + 30000) {
          this.#lease = undefined
          const lease = await bound(grant.iamClient(signal),signal)
          check()
          if (!Object.isFrozen(lease) || !Number.isSafeInteger(lease?.expiresAtMs) ||
              lease.expiresAtMs <= Date.now() + 30000 || typeof lease.chat !== 'function') reject('AUTH')
          this.#lease = lease
        }
        response = await bound(this.#lease.chat(request,signal),signal)
      } else {
        // The approved host's OCI SDK signs each final native request; the
        // adapter never constructs a signature or reads private-key material.
        response = await bound(grant.signedOciChat(request,signal),signal)
      }
      check()
      const decoded = decoder(route)
      const text = []
      if (route.stream) {
        if (typeof response?.[Symbol.asyncIterator] !== 'function') reject('INVALID_RESPONSE')
        iterator = response[Symbol.asyncIterator]()
      }
      for (;;) {
        check()
        const item = iterator ? await bound(iterator.next(),signal) : { value:response }
        check()
        if (item.done) { iterator = undefined; break }
        const delta = decoded.push(item.value)
        if (delta) {
          if (!text.length) yield {type:'block-start',index:0,blockType:'text'}
          check()
          text.push(delta)
          yield {type:'text-delta',index:0,text:delta}
        }
        if (!iterator) break
      }
      check()
      const assembled = text.join('')
      const {reason,usage} = decoded.done(assembled)
      yield {type:'block-end',index:0,block:{type:'text',text:assembled}}
      check()
      if (usage) yield {type:'usage',usage}
      check()
      yield {type:'finish',reason}
    } catch (error) {
      const code = options.signal?.aborted ? 'ABORTED' : !this.#live() ? 'AUTH'
        : timeout.aborted ? 'TIMEOUT' : classify(error)
      if (code === 'AUTH') this.#lease = undefined
      throw failure(code)
    } finally {
      local.abort()
      if (iterator?.return) void Promise.resolve().then(()=>iterator.return()).catch(()=>{})
    }
  }
}
