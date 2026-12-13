// There is no DNS lookup or provider discovery. A generic HTTPS name alone does
// not prove it is external. Only exact public hosts, never arbitrary subdomains.
export const hosts = Object.freeze([
  'example.com', 'github.com', 'developer.mozilla.org', 'docs.python.org', 'nodejs.org',
  'www.w3.org', 'www.rfc-editor.org', 'www.python.org', 'www.wikipedia.org',
  'ja.wikipedia.org', 'en.wikipedia.org', 'www.jma.go.jp', 'www.digital.go.jp',
  'www.nhk.or.jp', 'openai.com', 'www.openai.com', 'www.deepseek.com',
])
export const choices = Object.freeze({ url: 'URL', web: 'Web検索', ai: 'AI下書き', sources: '出典依頼の下書き' })
const secret = /(?:\b(?:token|password|passcode|passwd|secret|bearer|authorization|cookie|api[-_ ]?key|access[-_ ]?token|private[-_ ]?key|client[-_ ]?secret)\b(?:[ \t:=_-]+|$)|(?:パスワード|秘密鍵|認証コード|APIキー|トークン)[\s:=]+|(?:^|[^a-z0-9])(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|akia|asia[0-9]|eyj[a-z0-9_-]{5})|[a-z0-9_-]{22,}|[a-f0-9]{16,}|\d{9,})/iu
const controls = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029\ufffc]/u
const opaque = /(?=[a-z0-9_-]{16,})(?=[a-z0-9_-]*[a-z])(?=[a-z0-9_-]*\d)|\b(?:otp|pin|sessionid|apikey|auth|recovery[-_ ]code)[=: ]+\S|(?:ワンタイム|暗証番号|認証キー|セッションID)/iu
const sensitivePath = /(?:^|[./_-])(?:auth|oauth2?|invite|login|reset|redirect|share|private|session|password|token|key|account|settings|callback|signin)(?=[./_-]|$)/i
const internal = /\b(?:localhost|intranet|internal|localdomain|loopback|tauri|dsh-window|file:|data:|javascript:)\b/i
const urlLike = /[:/@\\%=&\[\]#]|\bhttps?\b|[a-z0-9_-][.。][a-z][a-z0-9-]*\b|(?:\d+[.。]){2}\d+|\.{2}/iu
const question = /[?？]|とは|なぜ|どうして|どのよう|教えて|できますか|違いは|説明して|すべき|\b(?:what|why|how|when|where|who|can|explain)\b/iu
const current = /最新|今日|今週|直近|今年|ニュース|天気|株価|為替|価格|現在|今の|速報|\b(?:latest|today|current|news|weather|price)\b/iu

const blocked = (reason, clear = false) => ({ kind: 'blocked', reason, clear })
const credentials = () => blocked('認証情報や識別子を含む可能性があるため、入力を消去しました。', true)

function safeUrl(text) {
  // Check the raw spelling before URL can silently discard syntax or normalize a path.
  const match = /^https:\/\/([a-z0-9.-]+)((?:\/[a-z0-9._~-]+)*\/?)$/i.exec(text)
  if (!match) return blocked('HTTPS のみです。ポート・クエリ・断片や特殊な文字は使えません。')
  const host = match[1].toLowerCase(), path = match[2] || '/'
  if (!hosts.includes(host)) return blocked('登録された公開サイトではありません。別の経路にも渡しません。')
  if (path.split('/').some(p => p === '.' || p === '..') || sensitivePath.test(path)) {
    return blocked('認証・移動用などのパスは扱えません。')
  }
  const url = new URL(text)
  if (url.hostname !== host || url.href !== 'https://' + host + path ||
      url.username || url.password || url.port || url.search || url.hash) return blocked('URL を確認できません。')
  return { kind: 'url', reason: '登録済みの公開サイトへの HTTPS リンクです。', text: url.href, host }
}

export function classify(raw) {
  if (typeof raw !== 'string' || raw.length > 240) return blocked('240 文字以内の短い入力にしてください。', true)
  if (controls.test(raw)) return blocked('改行や不可視文字を含む入力は使えません。', true)
  const text = raw.trim()
  if (!text) return { kind: 'empty' }
  const norm = text.normalize('NFKC')
  if (norm.includes('@') || secret.test(norm) || opaque.test(norm)) return credentials()
  if (internal.test(norm)) return blocked('内部の宛先や危険な形式は使えません。', true)
  if (/^https:\/\//i.test(text)) return safeUrl(text)
  if (urlLike.test(norm) || /(?<![\p{L}\p{N}-])(?:\d{1,3}\.\d+|0x[0-9a-f]+)\b/iu.test(norm)) {
    return blocked('完全な公開 HTTPS URL か、リンクを含まない語句を入力してください。')
  }
  if (!/^[\p{L}\p{M}\p{N} 、。,.!?「」『』()'"+－-]+$/u.test(norm) || !/[\p{L}\p{N}]/u.test(norm)) {
    return blocked('検索語句か質問を1行で入力してください。')
  }
  if (question.test(norm)) {
    if (current.test(norm)) return { kind: 'sources', text, reason: '新しい情報を尋ねる質問です。出典と確認日を求める下書きを提案します。' }
    return { kind: 'ai', text, reason: '質問や説明の依頼を含むので、AI への下書きを提案します。' }
  }
  return { kind: 'web', text, reason: '調べたい語句として、Web検索を提案します。' }
}

// This is a browser destination, NOT a silent fallback from a failing DSH provider.
// No preselected search site. The user must choose the single registered page explicitly.
export function plan(raw, route, site) {
  const item = classify(raw)
  if (!(item.kind in choices) || !Object.hasOwn(choices, route)) return
  if (item.kind === 'url') return route === 'url'
    ? { route, host: item.host, href: item.text } : undefined
  if (route === 'url') return
  if (route === 'web') {
    if (site !== 'google') return
    const page = new URL('https://www.google.com/search')
    page.searchParams.set('q', item.text)
    return { route, host: page.hostname, href: page.href, query: item.text }
  }
  const prefix = route === 'sources'
    ? '次の質問について出典と確認日を示し、最新情報を確認できない場合はその旨を明記してください。'
    : '次の質問に答えてください。'
  return { route, prompt: prefix + '\n' + item.text }
}
