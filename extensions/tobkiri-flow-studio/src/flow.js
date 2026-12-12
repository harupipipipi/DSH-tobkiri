// One data contract shared by the editor and the Host. Nothing here evaluates a step.
export const format = 'tobkiri.flow/1'
export const kinds = {
  text: { label: 'テキスト', output: 'text' },
  number: { label: '整数', output: 'number' },
  trim: { label: '前後の空白を除去', input: 'text', output: 'text', patch: true },
  upper: { label: '大文字に変換', input: 'text', output: 'text', patch: true },
  lower: { label: '小文字に変換', input: 'text', output: 'text', patch: true },
  join: { label: '文字を結合', input: 'text', output: 'text', multiple: true },
  length: { label: '文字数', input: 'text', output: 'number' },
  double: { label: '2倍', input: 'number', output: 'number', patch: true },
  increment: { label: '1を加える', input: 'number', output: 'number', patch: true },
  sum: { label: '合計', input: 'number', output: 'number', multiple: true },
  showText: { label: '文字を表示', input: 'text' },
  showNumber: { label: '数を表示', input: 'number' },
}
export const operations = { before: '前に挿入', after: '後に挿入', replace: '置換', remove: '削除' }
export const messages = {
  size: '定義か変更セットの上限を超えています。', syntax: 'JSON の形式を確認してください。',
  duplicate: '項目名、ID、役割名または接続が重複しています。',
  shape: '定義の形式・版・設定に未対応の項目があります。', identity: '保存対象と定義の ID が違います。',
  port: '入出力ポートが存在しません。', type: '接続または変更の入出力型が違います。',
  reference: '参照するノードまたは役割がありません。', cycle: '閉路があります。',
  single: '単一入力には接続が1本必要です。', multiple: '複数入力には異なる接続が2～4本必要です。',
  output: 'すべてのノードを1つの表示ノードにつないでください。',
  closed: 'この役割は指定した変更を許可していません。',
  order: '変更順は重複しない正の整数を指定してください。',
  conflict: '削除後の変更や、同じ役割の置換・削除が競合しています。',
  stale: '保存版が更新されました。編集内容を控え、最新の版を読み直してください。',
  denied: 'このプロファイルのローカル所有者だけが利用できます。',
  failed: '保存先に接続できません。書き込みの結果が不明な場合は履歴を確認してください。',
  corrupt: '保存データの整合性を確認できないため、上書きしません。',
}
export class Invalid extends Error {
  constructor(code, id) {
    super(messages[code] + (id ? '（' + id + '）' : ''))
    this.code = code
  }
}
export function check(ok, code = 'shape', id) {
  if (!ok) throw new Invalid(code, id)
}
export function keys(value, required, optional = []) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    required.every(k => Object.hasOwn(value, k)) &&
    Object.keys(value).every(k => required.includes(k) || optional.includes(k)))
}
export const validId = name => typeof name === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(name)
const label = s => typeof s === 'string' && s.length <= 64 && /^[\p{L}\p{M}\p{N} _.,!?、。！？ー-]+$/u.test(s)
const registered = (catalog, name) => typeof name === 'string' && Object.hasOwn(catalog, name)
const unique = list => new Set(list).size === list.length

// JSON.parse accepts duplicate keys. Check each object's decoded keys too so
// e.g. escaped IDs cannot silently select a different save target.
export function parse(text, limit = 16384) {
  check(typeof text === 'string' && text.length <= limit && new TextEncoder().encode(text).length <= limit, 'size')
  let data
  try { data = JSON.parse(text) } catch { throw new Invalid('syntax') }
  const stack = []
  for (const match of text.matchAll(/"(?:\\.|[^"\\])*"|[{}]/g)) {
    const token = match[0]
    if (token === '{') stack.push(new Set())
    else if (token === '}') stack.pop()
    else if (/^\s*:/.test(text.slice(match.index + token.length))) {
      const names = stack.at(-1)
      const name = JSON.parse(token)
      check(names && !names.has(name), 'duplicate')
      names.add(name)
    }
  }
  return data
}

function node(raw) {
  keys(raw, ['id', 'kind'], ['role', 'allow', 'value', 'separator'])
  const { id, kind, role, allow = [] } = raw
  check(validId(id) && registered(kinds, kind))
  const result = { id, kind }
  if (kind === 'text' || kind === 'number') {
    check(kind === 'text' ? label(raw.value) : Number.isSafeInteger(raw.value) && Math.abs(raw.value) <= 9999)
    result.value = raw.value
  } else check(!Object.hasOwn(raw, 'value'))
  if (kind === 'join') {
    check(['space', 'line', 'none'].includes(raw.separator))
    result.separator = raw.separator
  } else check(!Object.hasOwn(raw, 'separator'))
  check(Array.isArray(allow) && unique(allow) && allow.every(k => registered(operations, k)))
  if (role !== undefined) {
    check(validId(role) && kinds[kind].patch)
    result.role = role
    result.allow = [...allow]
  } else check(!Object.hasOwn(raw, 'allow'))
  return result
}

function edge(raw) {
  keys(raw, ['from', 'to'], ['output', 'input'])
  const { from, to, output = 'out', input = 'in' } = raw
  check(validId(from) && validId(to))
  check(output === 'out' && input === 'in', 'port')
  return { from, output, to, input }
}

// Validate effective ports AFTER resolving omitted handles. The edge array
// keeps the input order for join/sum. Layout order never changes those inputs.
function validate(nodes, edges) {
  check(nodes.length <= 24 && edges.length <= 48, 'size')
  const index = new Map(nodes.map(n => [n.id, kinds[n.kind]]))
  check(index.size === nodes.length && unique(nodes.map(n => n.role).filter(Boolean)), 'duplicate')
  const incoming = new Map(nodes.map(n => [n.id, []]))
  const outgoing = new Map(nodes.map(n => [n.id, []]))
  for (const link of edges) {
    const source = index.get(link.from), target = index.get(link.to)
    check(source && target, 'reference')
    check(source.output && target.input, 'port')
    check(source.output === target.input, 'type', link.to)
    incoming.get(link.to).push(link.from)
    outgoing.get(link.from).push(link.to)
  }
  const depth = new Map(), visiting = new Set()
  function visit(id) {
    if (depth.has(id)) return depth.get(id)
    check(!visiting.has(id), 'cycle', id)
    visiting.add(id)
    const rank = 1 + Math.max(-1, ...incoming.get(id).map(visit))
    depth.set(id, rank)
    visiting.delete(id)
    return rank
  }
  for (const id of index.keys()) visit(id)
  let sinks = 0
  for (const [id, spec] of index) {
    const sources = incoming.get(id)
    if (spec.multiple) check(sources.length >= 2 && sources.length <= 4, 'multiple', id)
    else if (spec.input) check(sources.length === 1, 'single', id)
    check(unique(sources), 'duplicate', id)
    if (!spec.output) sinks++
    else check(outgoing.get(id).length, 'output', id)
  }
  check(sinks === 1, 'output')
  return { nodes, edges, depth }
}

function action(value) {
  keys(value, ['id', 'role', 'order', 'op'], ['kind'])
  const { id, role, order, op, kind } = value
  check(validId(id) && validId(role) && registered(operations, op))
  check(Number.isSafeInteger(order) && order > 0 && order <= 9999, 'order')
  if (op === 'remove') check(!Object.hasOwn(value, 'kind'))
  else check(registered(kinds, kind) && kinds[kind].patch, 'type')
  return op === 'remove' ? { id, role, order, op } : { id, role, order, op, kind }
}

// Rewrite a private copy. Every insertion has its own permanent ID; replace
// retains the original anchor. Edges are redirected in place to keep fan-in order.
function modify(base, actions) {
  const named = new Map(base.nodes.filter(n => n.role).map(n => [n.role, n]))
  const after = new Map(), destructive = new Set()
  let { nodes, edges } = base
  for (const a of actions) {
    const anchor = named.get(a.role)
    check(anchor, 'reference', a.role)
    check(anchor.allow.includes(a.op), 'closed', a.role)
    check(nodes.some(n => n.id === anchor.id), 'conflict', a.role)
    if (a.op !== 'remove') check(kinds[anchor.kind].input === kinds[a.kind].input, 'type', a.role)
    if (a.op === 'remove' || a.op === 'replace') {
      check(!destructive.has(a.role), 'conflict', a.role)
      destructive.add(a.role)
    }
    if (a.op === 'replace') {
      nodes = nodes.map(n => n.id === anchor.id ? { ...n, kind: a.kind } : n)
    } else if (a.op === 'remove') {
      const parent = edges.find(e => e.to === anchor.id).from
      nodes = nodes.filter(n => n.id !== anchor.id)
      edges = edges.filter(e => e.to !== anchor.id).map(e => e.from === anchor.id ? { ...e, from: parent } : e)
    } else {
      nodes = [...nodes, { id: a.id, kind: a.kind }]
      if (a.op === 'before') {
        edges = edges.map(e => e.to === anchor.id ? { ...e, to: a.id } : e)
        edges.push(edge({ from: a.id, to: anchor.id }))
      } else {
        const tail = after.get(a.role) ?? anchor.id
        edges = edges.map(e => e.from === tail ? { ...e, from: a.id } : e)
        edges.push(edge({ from: tail, to: a.id }))
        after.set(a.role, a.id)
      }
    }
    validate(nodes, edges)
  }
  return validate(nodes, edges)
}

export function inspect(text, expectedId) {
  const raw = parse(text)
  keys(raw, ['format', 'id', 'title', 'implements', 'nodes', 'edges', 'changes'])
  check(raw.format === format && validId(raw.id) && validId(raw.implements) &&
    label(raw.title) && raw.title.trim())
  check(expectedId === undefined || expectedId === raw.id, 'identity')
  keys(raw.changes, ['for', 'actions'])
  check(raw.changes.for === raw.implements, 'identity')
  check(Array.isArray(raw.nodes) && Array.isArray(raw.edges) && Array.isArray(raw.changes.actions))
  check(raw.nodes.length <= 16 && raw.changes.actions.length <= 12, 'size')
  const nodes = raw.nodes.map(node), edges = raw.edges.map(edge)
  const base = validate(nodes, edges)
  const actions = raw.changes.actions.map(action).sort((a, b) => a.order - b.order)
  check(unique(actions.map(a => a.order)), 'order')
  check(unique([...nodes, ...actions].map(n => n.id)), 'duplicate')
  const definition = { format, id: raw.id, title: raw.title, implements: raw.implements,
    nodes, edges, changes: { for: raw.implements, actions } }
  check(new TextEncoder().encode(JSON.stringify(definition)).length <= 16384, 'size')
  return { definition, base, effective: modify(base, actions) }
}
