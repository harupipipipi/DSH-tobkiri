/**
 * @typedef {{ slug: string, reported: string }} Upstream
 * @typedef {{ gateway: 'openrouter'|'vercel-ai-gateway', provider: string, model: string, upstreams: Upstream[] }} GatewaySpec
 * @typedef {Pick<import('@earendil-works/pi-ai').OpenRouterRouting, 'order'|'only'|'allow_fallbacks'|'sort'>} RouterOptions
 * @typedef {Pick<import('@earendil-works/pi-ai').VercelGatewayRouting, 'order'|'only'>} VercelOptions
 */

// Only the trusted provider owner supplies a roster. User commands choose
// positions in that roster; never pass user-defined object keys or raw slugs.
const endpoints = new Map([
  ['openrouter', 'https://openrouter.ai/api/v1'],
  ['vercel-ai-gateway', 'https://ai-gateway.vercel.sh/v1'],
])

/** @param {GatewaySpec} specification */
export function catalog({ gateway, provider, model, upstreams, ...extra }) {
  const address = endpoints.get(gateway)
  if (Object.keys(extra).length || !address || typeof provider !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(provider) ||
    typeof model !== 'string' || !/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(model) || model.length > 128 ||
    /^openrouter\//i.test(model) || !Array.isArray(upstreams) || !upstreams.length || upstreams.length > 64) throw Error('Invalid gateway catalog')
  const seen = new Set()
  const entries = upstreams.map(({ slug, reported }) => {
    if (typeof slug !== 'string' || slug.length > 100 ||
      !/^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*){0,3}$/.test(slug) ||
      (gateway === 'vercel-ai-gateway' && slug.includes('/')) || seen.has(slug) ||
      typeof reported !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,47}$/.test(reported)) {
      throw Error('Invalid upstream roster')
    }
    seen.add(slug)
    return Object.freeze({ slug, reported })
  })
  return Object.freeze({ gateway, provider, model, address, entries: Object.freeze(entries) })
}

/** @returns {{error:string}|{label:string,options:RouterOptions|VercelOptions|null}} */
export function plan(route, input) {
  if (input === 'auto') return { label: '自動（この設定を解除）', options: null }
  const [mode, ...parts] = input.split(' ')
  const router = route.gateway === 'openrouter'
  let sort
  if (mode === 'sort') {
    if (!router) return { error: 'この版の Vercel 用アダプターは sort 非対応です。order または only を使ってください。' }
    sort = parts.shift()
    if (!['price', 'throughput', 'latency'].includes(sort)) {
      return { error: '並べ替えは price / throughput / latency から選んでください。' }
    }
  } else if (mode !== 'only' && mode !== 'order') {
    return { error: '未対応の条件です。/upstream で使用可能な条件を確認してください。' }
  }
  if (parts.length !== 1 || !/^[1-9]\d?(?:,[1-9]\d?){0,7}$/.test(parts[0])) {
    return { error: '登録済みの番号を1〜8件、カンマ区切りで指定してください。' }
  }
  const only = parts[0].split(',').map(n => route.entries[Number(n) - 1]?.slug)
  if (only.includes(undefined) || new Set(only).size !== only.length) {
    return { error: '範囲外または重複した番号です。/upstream で候補を確認してください。' }
  }
  /** @type {RouterOptions} */
  const options = { only }
  let label = '限定：' + only.join('、')
  if (mode === 'order') {
    options.order = [...only]
    label += '（この順で希望）'
  }
  if (router) options.allow_fallbacks = false
  if (sort) {
    options.sort = sort
    label += '／優先：' + sort + '（性能保証ではありません）'
  }
  return { label, options }
}

// Retain only the registered display string, not the raw event, generation
// ID, headers, completion, error or routing object. Ignore model names and
// ordered/attempted providers: none of those proves who served the response.
export function evidence(route, allowed) {
  const router = route.gateway === 'openrouter'
  let reported
  let ambiguous = false
  return {
    read(event) {
      if (event?.object !== 'chat.completion.chunk' || event.error) return
      const name = router ? event.provider : event.providerMetadata?.gateway?.routing?.finalProvider
      if (name === undefined) return
      const match = route.entries.find(item => item.reported === name)
      if (!match || (reported && reported !== name)) ambiguous = true
      else reported = match.reported
    },
    summary() {
      if (!reported || ambiguous) return '不明（有効な応答根拠なし）'
      const field = router ? 'provider' : 'providerMetadata.gateway.routing.finalProvider'
      const matches = route.entries.some(item => item.reported === reported && allowed.includes(item.slug))
      return reported + '（応答の ' + field + '）' + (matches ? '' : ' ※指定した候補と一致しません')
    },
  }
}
