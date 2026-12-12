import test from 'node:test'
import assert from 'node:assert/strict'
import { inspect, MAX_BYTES } from '../check.mjs'
import { run } from '../cli.mjs'

const scan = (source, lang = 'js') => inspect(Buffer.from(source), lang)
const body = text => 'export default function(pi){\n' + text + '\n}'
const define = name => 'pi.registerTool({name:' + name + ',parameters:{},async execute(){}});'
const input = (...texts) => texts.map(s => Buffer.from(s))
const args = ['--stdin', 'js', '--json']

test('same extension: later equal literal has the same local alias and references the previous declaration', () => {
  const source = body([define('"fictional_tool"'), define('"other"'), define('"fictional_\\u0074ool"'),
    define('"fictional_tool"')].join('\n'))
  const report = scan(source)
  assert.equal(report.status, 'manual-review')
  assert.deepEqual(report.rows.map(r => [r.line, r.column, r.id, r.previousRow]), [
    [2, 1, 1, undefined], [3, 1, 2, undefined], [4, 1, 1, 1], [5, 1, 1, 3],
  ])
  assert.deepEqual(report.rows[2].notes, ['DUPLICATE'])
  assert.doesNotMatch(JSON.stringify(report), /fictional|other/)
  assert.equal(scan(body(define('"other"'))).rows[0].id, 1)
})

test('TypeScript factory: stable per-event order; imports, hooks and handlers are never run', () => {
  const result = scan([
    'import type { ExtensionAPI } from "synthetic-type"',
    'import "synthetic-missing"',
    'throw new Error("would stop here")',
    'export default function demo (agent: ExtensionAPI) {',
    '  agent.on("session_start", async () => { throw new Error("unseen") })',
    '  agent.on("session_shutdown", function () {})',
    '  agent.on("session_start", () => {})',
    '}',
  ].join('\n'), 'ts')
  assert.deepEqual(result.rows.slice(0, 2).map(r => r.kind), ['IMPORT', 'MODULE'])
  assert.deepEqual(result.rows.slice(2).map(r => [r.event, r.order, r.line, r.column]),
    [['START', 1, 5, 3], ['SHUTDOWN', 1, 6, 3], ['START', 2, 7, 3]])
  assert.doesNotMatch(JSON.stringify(result), /synthetic|agent|unseen|stop here/)
})

test('identifies DSH reserved name, overlapping built-in arguments, and unresolved definition shape', () => {
  const result = scan(body(define('"run_code"') + define('"read"') + 'pi.registerTool({name:"x"})'))
  assert.deepEqual(result.rows.map(r => r.notes), [['RESERVED'], ['BUILTIN'], ['SHAPE']])
})

test('spread, getter, overwritten or computed name and dynamic references are never treated as static names', () => {
  const calls = ['{name:"x",...rest}', '{["name"]:"x"}', '{name:"x", name:"x"}', '{get name(){return "x"}}',
    '{name:compute()}', '{name}', '{name:"x",__proto__:other}', 'definition']
  const rows = scan(body(calls.map(d => 'pi.registerTool(' + d + ')').join(';'))).rows
  assert.equal(rows.length, calls.length)
  assert(rows.every(r => r.kind === 'UNKNOWN_TOOL' && !('id' in r)))
})

test('comments, strings, nested calls, aliases, optional chains and conditional code are not registrations', () => {
  const rows = scan(body([
    '// pi.registerTool({name:"sample"})',
    'const text = "pi.registerTool()";',
    'if(flag) pi.registerTool({name:"x"});',
    'other.registerTool({name:"x"});',
    'pi?.registerTool({name:"x"});',
    'pi["registerTool"]({name:"x"});',
    'pi.on("session_start", () => {pi.registerTool({name:"x"})});',
  ].join('\n'))).rows
  assert.deepEqual(rows.map(r => r.kind), [...Array(5).fill('OPAQUE'), 'EVENT'])
})

test('unmapped API and dependency strings are not echoed; events use a closed vocabulary', () => {
  const result = scan(body('pi.on("sample",()=>{});pi.on(name,()=>{});pi.on("tool_call",cb);' +
    'pi.on("tool_result",()=>{});pi.registerProvider("sample");pi.sample();'))
  assert.deepEqual(result.rows.map(r => r.kind), ['UNKNOWN_EVENT','UNKNOWN_EVENT','UNKNOWN_EVENT',
    'EVENT','PROVIDER','OTHER_API'])
  assert.equal(result.rows[3].event, 'POST_TOOL')
  assert.doesNotMatch(JSON.stringify(result), /sample/)
})

test('rejects non-factory modules, invalid UTF-8, unsupported TS and oversized or excessively long inventories', () => {
  for (const source of ['export default x', 'export default ({on})=>{}', 'export default x=>x.on()']) {
    assert.deepEqual(scan(source), { error: 'FACTORY' })
  }
  assert.deepEqual(inspect(Uint8Array.of(0xff), 'js'), { error:'SYNTAX' })
  assert.deepEqual(scan('enum E { A } ' + body(''), 'ts'), { error:'SYNTAX' })
  assert.deepEqual(scan('語'.repeat(MAX_BYTES / 3 + 1)), { error:'SIZE' })
  assert.deepEqual(scan(body('pi.on("session_start",()=>{});'.repeat(81))), { error:'LIMIT' })
})

test('CLI: discloses no path or arbitrary strings in normal, JSON or malformed input', async () => {
  for (const source of [body(define('"DO_NOT_ECHO"')), 'import "DO_NOT_ECHO";'+body(''),
    'export default function(pi) { "DO_NOT_ECHO"', body('pi.DO_NOT_ECHO()')]) {
    for (const params of [args, args.slice(0,2), ['--stdin','ts']]) {
      const result = await run(params,input(source))
      assert.doesNotMatch(result.output, /DO_NOT_ECHO|export default|\.mjs:/)
    }
  }
  assert.equal((await run(args,input('invalid {'))).exitCode,2)
  const human = await run(args.slice(0,2),input(body(define('"x"') + define('"x"'))))
  assert.match(human.output, /重複拒否/)
  assert.match(human.output, /互換判定なし/)
})

test('CLI: explicit pipe only, no filenames; stops on oversized input before reading more', async () => {
  let reads = 0
  const unread = { async *[Symbol.asyncIterator]() { reads++ } }
  for (const params of [[], ['--stdin','other'], [...args,'sample.ts'], ['sample.ts']]) {
    assert.equal((await run(params,unread)).exitCode,2)
  }
  assert.equal((await run(args, { ...unread,isTTY:true })).exitCode,2)
  assert.equal(reads, 0)
  let reached=false
  async function *oversized() {
    yield Buffer.alloc(MAX_BYTES)
    yield Buffer.from('x')
    reached=true
  }
  const result = await run(args,oversized())
  assert.deepEqual(JSON.parse(result.output), {error:'SIZE'})
  assert.equal(reached,false)
  const ok = await run(args,input('export default pi => {', 'pi.on("session_start",()=>{});', '}'))
  assert.equal(ok.exitCode,0)
  assert.equal(JSON.parse(ok.output).rows[0].event, 'START')
})

test('human and JSON reports keep literal names private and have no success verdict', async () => {
  const source = body(['pi.on("input", () => {})', 'pi.registerCommand("NO_ECHO",{})',
    'pi.on("before_provider_request",()=>{})','pi.registerMcpServer("NO_ECHO",{})',
    define('"run_code"'), define('"NO_ECHO"')].join(';'))
  const report = await run(args, input(source))
  assert.equal(JSON.parse(report.output).status, 'manual-review')
  const result = await run(args.slice(0,2), input(source))
  assert.match(result.output, /予約名/)
  assert.match(result.output, /対象外/)
  assert.doesNotMatch(report.output + result.output, /NO_ECHO|run_code|pi\./)
})

test('one report only: failing stream and late syntax errors never publish a partial inventory', async () => {
  async function *bad() { yield Buffer.from(body(define('"private"'))); throw new Error('not published') }
  const interrupted = await run(args, bad())
  assert.deepEqual(JSON.parse(interrupted.output), {error:'INPUT'})
  const source = body(define('"private"')) + ' !!!'
  assert.deepEqual(JSON.parse((await run(args, input(source))).output), {error:'SYNTAX'})
})

test('a directly captured on() return is not proof of teardown', async () => {
  const source = body('const hiddenName = pi.on("session_start",()=>{}); hiddenName();')
  const report = scan(source)
  assert.equal(report.rows[0].unsubscribeBound,true)
  assert.equal(report.rows[1].kind,'OPAQUE')
  const { output } = await run(args.slice(0,2),input(source))
  assert.match(output,/実際の解除は不明/)
  assert.doesNotMatch(output + JSON.stringify(report),/hiddenName/)
})
