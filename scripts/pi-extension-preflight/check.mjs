// One untrusted text, never a module. Keep source values inside inspect(): the
// public result contains only positions, local ordinals and fixed vocabulary.
import { stripTypeScriptTypes } from 'node:module'
import { parse } from 'acorn'

export const MAX_BYTES = 32 * 1024
const MAX_ROWS = 80
const EVENTS = new Map([
  ['session_start', 'START'], ['session_shutdown', 'SHUTDOWN'],
  ['tool_call', 'PRE_TOOL'], ['tool_result', 'POST_TOOL'],
  ['input', 'INPUT'], ['before_agent_start', 'BEFORE_AGENT'],
  ['before_provider_request', 'REQUEST'], ['provider_stream_event', 'STREAM'],
])
const OTHER = new Map([
  ['registerCommand', 'COMMAND'], ['registerFlag', 'FLAG'],
  ['registerShortcut', 'SHORTCUT'], ['registerMessageRenderer', 'RENDERER'],
  ['registerProvider', 'PROVIDER'], ['registerMcpServer', 'MCP'],
])
const BUILT_INS = new Set(['bash', 'read', 'edit', 'write', 'grep', 'find'])

const fn = node => node && !node.generator &&
  ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node.type)
const literal = node => node?.type === 'Literal' && typeof node.value === 'string' ? node.value : null

// Computed keys, duplicate properties, getters, spreads and inherited objects
// make even the name ambiguous. Do not inspect values or execute initializers.
function fields(node) {
  if (node?.type !== 'ObjectExpression') return null
  const result = new Map()
  for (const p of node.properties) {
    if (p.type !== 'Property' || p.computed || p.kind !== 'init') return null
    const key = p.key.type === 'Identifier' ? p.key.name : literal(p.key)
    if (key === null || key === '__proto__' || result.has(key)) return null
    result.set(key, p.value)
  }
  return result
}

function describeTool(args, tools, row) {
  const props = args.length === 1 && fields(args[0])
  const name = props && literal(props.get('name'))
  if (!name) return { kind: 'UNKNOWN_TOOL' }
  const prior = tools.get(name)
  const id = prior?.id ?? tools.size + 1
  tools.set(name, { id, row })
  const notes = []
  if (name === 'run_code') notes.push('RESERVED')
  if (BUILT_INS.has(name)) notes.push('BUILTIN')
  if (prior) notes.push('DUPLICATE')
  const schema = props.get('parameters')
  if (!schema || ['Literal', 'ArrayExpression'].includes(schema.type) || !fn(props.get('execute'))) {
    notes.push('SHAPE')
  }
  return { kind: 'TOOL', id, ...(prior && { previousRow: prior.row }), notes }
}

function describeCall(expr, param, state) {
  if (expr?.type !== 'CallExpression' || expr.optional) return { kind: 'OPAQUE' }
  const { callee, arguments: args } = expr
  if (callee.type !== 'MemberExpression' || callee.computed || callee.optional ||
    callee.object.type !== 'Identifier' || callee.object.name !== param) return { kind: 'OPAQUE' }
  const method = callee.property.name
  if (method === 'registerTool') return describeTool(args, state.tools, state.rows.length + 1)
  if (method !== 'on') return { kind: OTHER.get(method) ?? 'OTHER_API' }
  const event = EVENTS.get(literal(args[0]))
  if (!event || args.length !== 2 || !fn(args[1])) return { kind: 'UNKNOWN_EVENT' }
  const order = (state.counts.get(event) ?? 0) + 1
  state.counts.set(event, order)
  return { kind: 'EVENT', event, order }
}

export function inspect(bytes, language) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_BYTES) return { error: 'SIZE' }
  if (!['js', 'ts'].includes(language)) return { error: 'USAGE' }
  let program
  try {
    const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (source.includes('\0')) return { error: 'SYNTAX' }
    const code = language === 'ts' ? stripTypeScriptTypes(source, { mode: 'strip' }) : source
    program = parse(code, { sourceType: 'module', ecmaVersion: 'latest', locations: true })
  } catch {
    // Never return native diagnostics: parsers may embed source text.
    return { error: 'SYNTAX' }
  }

  const factory = program.body.find(n => n.type === 'ExportDefaultDeclaration')?.declaration
  if (!fn(factory) || factory.params.length !== 1 || factory.params[0].type !== 'Identifier' ||
    factory.body.type !== 'BlockStatement') return { error: 'FACTORY' }

  const param = factory.params[0].name
  const state = { rows: [], tools: new Map(), counts: new Map() }
  const other = program.body.filter(n => n.type !== 'ExportDefaultDeclaration' && n.type !== 'EmptyStatement')
  const body = factory.body.body.filter(n => n.type !== 'EmptyStatement' && !n.directive)
  if (other.length + body.length > MAX_ROWS) return { error: 'LIMIT' }
  const add = (node, entry) => {
    const { line, column } = node.loc.start
    state.rows.push({ line, column: column + 1, ...entry })
  }
  for (const n of other) add(n, { kind: n.type === 'ImportDeclaration' ? 'IMPORT' : 'MODULE' })
  for (const n of body) {
    // Pi on() returns an unsubscribe function. Seeing its binding tells us
    // nothing about whether, when or how often the extension releases it.
    const binding = n.type === 'VariableDeclaration' && n.kind === 'const' &&
      n.declarations.length === 1 && n.declarations[0].id.type === 'Identifier'
    const expr = binding ? n.declarations[0].init : n.type === 'ExpressionStatement' ? n.expression : null
    const entry = describeCall(expr, param, state)
    if (binding && entry.kind === 'EVENT') entry.unsubscribeBound = true
    add(n, entry)
  }
  // Source order of direct calls only, not the execution order of JS. Top-level
  // declarations are intentionally reported separately, ahead of the factory.
  return { status: 'manual-review', rows: state.rows }
}
