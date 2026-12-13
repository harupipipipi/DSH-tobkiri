// A declaration reader, NOT a Chrome validator, extension loader or permission oracle.
const maxBytes = 64 * 1024
const limit = 64
const invisible = /[\p{C}\p{Zl}\p{Zp}]/u
const own = (obj, key) => Object.hasOwn(obj, key)
const object = value => !!value && typeof value === 'object' && !Array.isArray(value)
const short = s => typeof s === 'string' && s.length <= 256 && !!s.trim() && !invisible.test(s)
function need(condition, reason = 'invalid') {
  if (!condition) throw Error(reason)
}

function parse(bytes) {
  need(bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= maxBytes, 'size')
  let source, manifest
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    manifest = JSON.parse(source)
  } catch { throw Error('json') }
  need(object(manifest))
  // The text already passed JSON.parse. Re-scan only delimiters and whole string
  // tokens to catch ambiguous keys, including escaped spellings of the same key.
  const stack = []
  for (const [token] of source.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[[\]{}]/g)) {
    if (token === '{' || token === '[') {
      need(stack.length < 12, 'size')
      stack.push(new Set())
    } else if (token === '}' || token === ']') stack.pop()
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1))
      const keys = stack.at(-1)
      need(!keys.has(key), 'duplicate')
      need(!['__proto__', 'constructor', 'prototype'].includes(key) && short(key))
      keys.add(key)
    }
  }
  need(manifest.manifest_version === 3, 'mv3')
  need(short(manifest.name) && manifest.name.length <= 75)
  need(version(manifest.version), 'version')
  if (own(manifest, 'minimum_chrome_version')) need(version(manifest.minimum_chrome_version), 'version')
  return manifest
}

function version(s) {
  if (typeof s !== 'string' || !/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){0,3}$/.test(s)) return false
  const parts = s.split('.').map(Number)
  return parts.every(n => n <= 65535) && parts.some(n => n > 0)
}

const hiddenApi = '非表示の API 名（未評価）'
const capabilities = {
  activeTab: '本人の操作で現在のタブに一時アクセス',
  tabs: 'タブの URL やタイトルなど',
  scripting: 'ページ上でのスクリプト操作',
  storage: '拡張用のデータ保存',
  notifications: '通知',
  alarms: 'タイマー',
  contextMenus: '右クリックメニュー',
  bookmarks: 'ブックマーク',
  downloads: 'ダウンロード管理',
  history: '閲覧履歴',
  cookies: 'Cookie API（対象ホストの権限も必要）',
  clipboardRead: 'クリップボードの読み取り',
  clipboardWrite: 'クリップボードへの書き込み',
  webRequest: '通信リクエストの観測',
  declarativeNetRequest: '規則による通信の変更',
  management: '他の拡張の管理',
  nativeMessaging: '対応するネイティブアプリとの通信',
  debugger: 'デバッガーへのアクセス',
  sidePanel: 'サイドパネル',
  identity: 'アカウント連携',
  idle: '利用状態の確認',
  unlimitedStorage: '拡張の保存容量の拡大',
}
const keys = new Set(['manifest_version', 'name', 'version', 'minimum_chrome_version', 'description',
  'version_name', 'short_name', 'default_locale', 'icons', 'action', 'background', 'permissions',
  'externally_connectable', 'oauth2', 'web_accessible_resources', 'declarative_net_request',
  'optional_permissions', 'host_permissions', 'optional_host_permissions', 'content_scripts'])
const scriptKeys = new Set(['matches', 'exclude_matches', 'include_globs', 'exclude_globs', 'all_frames',
  'match_about_blank', 'match_origin_as_fallback', 'run_at', 'world', 'js', 'css'])

function array(value = []) {
  need(Array.isArray(value))
  need(value.length <= limit, 'size')
  return value
}
function strings(value) {
  const values = array(value)
  need(values.every(short))
  return values
}

// A conservative display subset. No address is opened or resolved. Reject userinfo,
// query strings and non-canonical hosts rather than presenting approximate access.
function pattern(value, hostPermission, notes) {
  if (value === '<all_urls>') {
    notes.add('すべての対応 URL を含む宣言があります。')
    return value
  }
  const match = /^(https?|file|\*):\/\/([^/]*)(\/[a-zA-Z0-9._~/*-]*)$/.exec(value)
  need(match, 'pattern')
  const [, scheme, authority, path] = match
  if (scheme === 'file') {
    need(!authority && (hostPermission || path === '/*'), 'pattern')
    notes.add('ローカルファイルが対象です。実際のアクセスにはブラウザー側の個別設定も必要です。')
  } else {
    const name = /^([a-zA-Z0-9.*-]+)(?::(\*|[1-9]\d{0,4}))?$/.exec(authority)
    need(name && (!name[2] || name[2] === '*' || +name[2] <= 65535), 'pattern')
    const host = name[1]
    if (host !== '*') {
      const labels = host.replace(/^\*\./, '').split('.')
      need(labels.every(label => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label)), 'pattern')
    }
    if (scheme === '*' || host.includes('*')) notes.add('ワイルドカードの対象を確認してください。')
    if (!name[2] || name[2] === '*') notes.add('ポート未指定または * の宣言はポートを限定しません。')
  }
  if (hostPermission && path !== '/*') notes.add('ホスト権限のパスは制限にならないため、/* として表示します。')
  return hostPermission ? scheme + '://' + authority + '/*' : value
}

function script(item, notes, unknown) {
  need(object(item))
  if (Object.keys(item).some(k => !scriptKeys.has(k))) unknown.add('自動挿入に未対応の指定があります。')
  const matches = strings(item.matches)
  const js = strings(item.js).length, css = strings(item.css).length
  need(matches.length && js + css)
  const run = item.run_at === undefined ? 'document_idle' : item.run_at
  const world = item.world === undefined ? 'ISOLATED' : item.world
  need(['document_start', 'document_end', 'document_idle'].includes(run) && ['MAIN', 'ISOLATED'].includes(world))
  for (const key of ['all_frames', 'match_about_blank', 'match_origin_as_fallback']) {
    if (own(item, key)) need(typeof item[key] === 'boolean')
  }
  const join = values => values.map(v => pattern(v, false, notes)).sort().join('、')
  const rows = ['対象 ' + join(matches)]
  const excluded = strings(item.exclude_matches)
  if (excluded.length) rows.push('除外 ' + join(excluded))
  for (const [key, label] of [['include_globs', '追加条件'], ['exclude_globs', '追加除外']]) {
    const globs = strings(item[key])
    if (!globs.length) continue
    need(globs.every(g => /^[a-zA-Z0-9._~/*?-]+$/.test(g)), 'pattern')
    rows.push(label + ' ' + globs.toSorted().join('、'))
  }
  rows.push(item.all_frames ? '一致する全フレーム' : '最上位のみ')
  if (item.match_about_blank) rows.push('about:blank を含む指定')
  if (item.match_origin_as_fallback) rows.push('作成元が一致する関連フレームも対象')
  if (world === 'MAIN') notes.add('MAIN はページのスクリプトと実行環境を共有します。')
  rows.push(run, world, 'JS ' + js + '件・CSS ' + css + '件')
  return rows.join(' ／ ')
}

export const sections = {
  permissions: '必須 API', optional_permissions: '任意 API（実行時）',
  host_permissions: '必須ホスト', optional_host_permissions: '任意ホスト（実行時）',
  content_scripts: 'ページへの自動挿入', background: 'バックグラウンド処理',
}

function describe(m) {
  const notes = new Set(), unknown = new Set()
  if (Object.keys(m).some(k => !keys.has(k))) unknown.add('この画面で比較できない宣言があります。')
  if (own(m, 'externally_connectable')) unknown.add('externally_connectable の外部接続元は未評価です。')
  if (own(m, 'web_accessible_resources')) unknown.add('web_accessible_resources の公開先と内容は未評価です。')
  if (own(m, 'declarative_net_request')) unknown.add('通信の変更規則は未評価です。')
  if (own(m, 'oauth2')) unknown.add('OAuth の権限範囲は未評価です。')
  const api = key => strings(m[key]).map(v => {
    if (!own(capabilities, v)) {
      unknown.add('意味を確認できない API 名があります。')
      if (/^[a-zA-Z][a-zA-Z0-9.]{0,47}$/.test(v)) return v + '（未評価）'
      unknown.add('非表示の API 名は、表示だけでは同じ指定か確認できません。')
      return hiddenApi
    }
    return v + ' · ' + capabilities[v]
  })
  const hosts = key => strings(m[key]).map(v => pattern(v, true, notes))
  const rows = {
    permissions: api('permissions'), optional_permissions: api('optional_permissions'),
    host_permissions: hosts('host_permissions'), optional_host_permissions: hosts('optional_host_permissions'),
    content_scripts: array(m.content_scripts).map(value => script(value, notes, unknown)), background: [],
  }
  if (own(m, 'background')) {
    need(object(m.background) && short(m.background.service_worker))
    rows.background.push('サービスワーカーの宣言あり')
  }
  // Compare API names before masking, while both lists are still available here.
  if (m.permissions?.some(v => m.optional_permissions?.includes(v)) ||
      rows.host_permissions.some(v => rows.optional_host_permissions.includes(v))) {
    unknown.add('必須と任意の両方に同じ指定があります。')
  }
  return { rows, notes: [...notes], unknown: [...unknown] }
}

export async function readManifest(file) {
  need(file instanceof File && file.name === 'manifest.json' && file.webkitRelativePath === '', 'file')
  need(file.size > 0 && file.size <= maxBytes, 'size')
  let bytes
  try { bytes = new Uint8Array(await file.slice(0, maxBytes + 1).arrayBuffer()) }
  catch { throw Error('changed') }
  need(bytes.length === file.size, 'changed')
  const manifest = parse(bytes)
  const audit = describe(manifest)
  need(globalThis.crypto?.subtle, 'crypto')
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const digest = [...hash].map(x => x.toString(16).padStart(2, '0')).join('')
  return {
    digest, name: /^[\p{L}\p{N}\p{M} _()+.,・-]+$/u.test(manifest.name) ? manifest.name : '名称非表示',
    version: manifest.version,
    minimum: manifest.minimum_chrome_version, ...audit,
  }
}

// Compare literal declarations, not effective Chromium access. Preserve multiplicity
// (including repeated content script groups); object/source paths never become links.
export function compare(candidate, previous) {
  const diff = {}, promoted = []
  for (const key of Object.keys(sections)) {
    const removed = [...(previous?.rows[key] ?? [])]
    if (previous && (key === 'permissions' || key === 'host_permissions')) {
      const before = previous.rows['optional_' + key]
      for (const value of new Set(candidate.rows[key])) {
        if (!value.endsWith('（未評価）') && before.includes(value) && !removed.includes(value)) promoted.push(value)
      }
    }
    const values = candidate.rows[key].map(text => {
      const index = removed.indexOf(text)
      if (index < 0) return { text, change: previous ? 'added' : 'current' }
      removed.splice(index, 1)
      // Matching placeholders account for counts, not the identity of the hidden names.
      const unknown = text === hiddenApi && candidate.digest !== previous.digest
      return { text, change: unknown ? 'unknown' : 'kept' }
    })
    diff[key] = [...values, ...removed.map(text => ({ text, change: 'removed' }))]
  }
  let status = 'single'
  if (previous) {
    const a = previous.version.split('.').map(Number), b = candidate.version.split('.').map(Number)
    const delta = [0, 1, 2, 3].map(i => (b[i] ?? 0) - (a[i] ?? 0)).find(d => d !== 0)
    status = candidate.digest === previous.digest ? 'identical' : !delta ? 'repacked' : delta > 0 ? 'newer' : 'older'
  }
  return { diff, status, promoted }
}
