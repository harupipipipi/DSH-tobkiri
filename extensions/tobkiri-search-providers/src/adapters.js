// Host only. No configurable URI, key name, headers, redirects or follow-up fetch.
export const providers = Object.freeze({
  brave: Object.freeze({ id: 'tobkiri-brave', title: 'Brave Search',
    endpoint: 'https://api.search.brave.com/res/v1/web/search', ref: 'TOBKIRI_BRAVE_SEARCH_API_KEY',
    controls: 'ページの日付・地域。ドメイン指定不可。SafeSearch strict' }),
  tavily: Object.freeze({ id: 'tobkiri-tavily', title: 'Tavily',
    endpoint: 'https://api.tavily.com/search', ref: 'TOBKIRI_TAVILY_SEARCH_API_KEY',
    controls: '推定公開日・ドメイン。地域指定不可。basic / safe_search' }),
})
export const names = Object.keys(providers)
export class Refusal extends Error {}
export function requireThat(ok, code = 'input') {
  if (!ok) throw new Refusal(code)
}
export function fields(value, keys) {
  requireThat(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(k => keys.includes(k)))
}

const day = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s
const domain = s => typeof s === 'string' && s.length <= 200 &&
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(s) &&
  !/(?:\.localhost|\.internal|\.local|\.lan|\.home|\.onion|\.arpa)$/.test(s)
const within = (name, scope) => name === scope || name.endsWith('.' + scope)
const sensitive = s => /(?:bearer|password|api[_ -]?key|access[_ -]?token|secret|tvly-|sk-|gh[pousr]_|github_pat_|[a-z0-9_-]{28,})/i.test(s)

export function plan(input, policy) {
  fields(input, ['primary', 'second', 'mode', 'attempts', 'query', 'count', 'from', 'to', 'region', 'include', 'exclude'])
  const { primary, second, mode, attempts, query, count, from = '', to = '', region = '',
    include = '', exclude = '' } = input
  requireThat(typeof query === 'string' && query.length <= 240 && query.trim() === query &&
    /^[\p{L}\p{M}\p{N} ,.!?、。！？ー-]+$/u.test(query) && query.split(/ +/).length <= 60 &&
    !sensitive(query), 'query')
  requireThat(names.includes(primary) && ['one', 'on429', 'both'].includes(mode))
  requireThat(Number.isSafeInteger(count) && count >= 1 && count <= 10)
  requireThat(attempts === 1 || attempts === 2)
  if (mode === 'one') requireThat(second === undefined && attempts === 1)
  else requireThat(policy.pair && names.includes(second) && second !== primary, 'disabled')
  const order = mode === 'one' ? [primary] : [primary, second]
  requireThat(order.every(name => policy.allow.includes(name)), 'disabled')
  requireThat((from === '' && to === '') || (day(from) && day(to) && from < to), 'date')
  requireThat((include === '' || domain(include)) && (exclude === '' || domain(exclude)) &&
    !(include && exclude && (within(include, exclude) || within(exclude, include))), 'domain')
  requireThat(['', 'JP', 'US'].includes(region))
  // Every candidate must be able to honor every filter. Never silently weaken
  // a constraint when a second service is selected, even for an error-only path.
  requireThat(!(order.includes('brave') && (include || exclude)), 'unsupported')
  requireThat(!(order.includes('tavily') && region), 'unsupported')
  return Object.freeze({ order: Object.freeze(order), mode, attempts, query, count, from, to, region, include, exclude })
}

function parameters(name, p) {
  if (name === 'brave') return {
    q: p.query, count: p.count, country: p.region || 'ALL', result_filter: ['web'],
    safesearch: 'strict', operators: false, operators_fallback: false, spellcheck: false, text_decorations: false,
    ...(p.from ? { freshness: p.from + 'to' + p.to } : {}),
  }
  return {
    query: p.query, max_results: p.count, topic: 'general', search_depth: 'basic',
    auto_parameters: false, include_answer: false, include_raw_content: false, safe_search: true,
    ...(p.from ? { start_date: p.from, end_date: p.to, filter_by_published_date: true } : {}),
    ...(p.include ? { include_domains: [p.include], include_domains_mode: 'restrict' } : {}),
    ...(p.exclude ? { exclude_domains: [p.exclude] } : {}),
  }
}

const MAX_BYTES = 256 * 1024
async function read(response, signal) {
  requireThat(/^application\/json\s*(;|$)/i.test(response.headers.get('content-type') ?? ''))
  requireThat(Number(response.headers.get('content-length') ?? 0) <= MAX_BYTES)
  const fragments = []
  let size = 0
  for await (const chunk of response.body) {
    signal.throwIfAborted()
    size += chunk.byteLength
    requireThat(size <= MAX_BYTES)
    fragments.push(chunk)
  }
  return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(fragments)))
}

// No response body, excerpts, vendor answer, query parameters, error details
// or provider-supplied markup leaves this boundary. Never visit result URLs.
function source(row, name, p, key) {
  const raw = row?.url
  if (typeof raw !== 'string' || raw.length > 1024 || !raw.startsWith('https://') ||
      /[\s@?#\\()[\]<>"'`]/u.test(raw) || raw.includes(key)) return
  let url, path
  try { url = new URL(raw); path = decodeURIComponent(url.pathname) } catch { return }
  if (url.port || !domain(url.hostname) || path.includes(key) || sensitive(path)
      || /[\p{C}\\?#@]/u.test(path)) return
  if ((p.include && !within(url.hostname, p.include)) || (p.exclude && within(url.hostname, p.exclude))) return
  const label = typeof row.title === 'string' && !row.title.includes(key) && !sensitive(row.title)
    ? row.title.replace(/[\p{C}<>()\[\]]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 150) : ''
  return { url: url.href, title: providers[name].title + ' · ' + (label || url.hostname) }
}

export async function transmit(name, p, key, signal) {
  const vendor = providers[name]
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' }
  if (name === 'brave') headers['X-Subscription-Token'] = key
  else headers.Authorization = 'Bearer ' + key
  let response
  try {
    response = await fetch(vendor.endpoint, {
      method: 'POST', headers, signal, redirect: 'error', credentials: 'omit', cache: 'no-store',
      body: JSON.stringify(parameters(name, p)),
    })
    requireThat(!response.redirected && (!response.url || response.url === vendor.endpoint))
    if (response.status === 429) return { status: 'rate', received: true }
    if (response.status !== 200) return { status: 'rejected', received: true }
    const data = await read(response, signal)
    const rows = name === 'brave' ? data.web?.results : data.results
    requireThat(Array.isArray(rows) && !Object.hasOwn(data, 'error'))
    const sources = rows.slice(0, p.count).map(row => source(row, name, p, key)).filter(Boolean)
    return { status: 'ok', received: true, sources, dropped: rows.length !== sources.length }
  } catch {
    return { status: signal.aborted ? 'aborted' : response ? 'invalid' : 'unknown', received: !!response }
  } finally {
    if (response?.body && !response.bodyUsed) void response.body.cancel().catch(() => {})
  }
}
