import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { compare, selection } from '../policy.js'

const a = { provider: 'p', model: 'alpha', reasoningEffort: 'low' }
const b = { provider: 'p', model: 'beta', reasoningEffort: 'high' }
const c = { provider: 'q', model: 'alpha' }
const inspect = extra => compare({ current: b, header: a, snapshot: a, fixed: c,
  providers: ['p', 'q'], allowed: [a, b, c], ...extra })
const forbidden = () => { throw Error('must not access payloads or dispatch') }

function fixture() {
  const events = {}
  const state = { model: { ...a }, header: { config: { ...a } }, preset: 'standard',
    providers: ['p', 'q'], allowed: [a, b, c] }
  const session = { seq: 12, inheritedEventCount: 0, requestHeader: () => state.header,
    readEvents: forbidden, append: forbidden, snapshotEvents: forbidden }
  const agent = { id: 'agent', status: 'idle', session, ctx: {},
    model: { current: () => state.model, select: forbidden } }
  const provider = { continuable: true, inheritsParentContext: false, capabilities: { agentOptions: true } }
  const services = {
    agentPresets: { composedPreset: () => state.preset },
    subagents: { getProvider: name => name === 'spawn' ? provider : undefined, startActivation: forbidden },
    subagentModelSelection: { defaultRoute: () => state.defaultRoute, allowedRoutes: () => state.allowed },
  }
  let definition
  const ctx = {
    commands: { register: value => { definition = value } }, agents: { get: () => agent },
    llm: { listProviders: () => state.providers.map(id => ({ id })),
      listModels: forbidden, resolveCallConfig: forbidden, prepareCall: forbidden, stream: forbidden },
    on: (name, fn) => { events[name] = fn }, get: name => services[name],
  }
  apply(ctx)
  assert.equal(definition.name, 'modelinherit')
  assert.equal(definition.recordInput, false)
  assert.deepEqual(Object.keys(events), ['llm/adapters-updated', 'tools/change'])
  const run = (rawInput, options) => definition.handler({
    rawInput, agent, attachments: [], signal: new AbortController().signal, ...options,
  }).text
  return { state, session, agent, provider, events, run, ctx }
}

test('current, fixed, and explicit start are independent detached selections', () => {
  const { state, session, run } = fixture()
  run('start')
  state.model.model = 'beta'
  session.seq++
  run('fix')
  state.model.model = 'gamma'
  const text = run('show')
  assert.match(text, /希望：呼出時に継承 → p \/ gamma/)
  assert.match(text, /希望：比較開始時に固定 → p \/ alpha/)
  assert.match(text, /希望：明示固定 → p \/ beta/)
  assert.match(text, /比較開始 seq 12、固定候補 seq 13/)
  assert.match(text, /実行なし/)
  assert.deepEqual(state.model, { ...a, model: 'gamma' })
})
test('same route, explicit default: only the delegation tool clears compatible effort', () => {
  const { state, run } = fixture()
  state.model = { ...b }
  run('start')
  run('fix default')
  const fixed = run('show').split('希望：明示固定')[1].split('希望：比較開始')[0]
  assert.match(fixed, /子Agent：p \/ beta（思考：指定なし・既定値未確認） · 指定値と同じ/)
  assert.match(fixed, /Workflow：p \/ beta（思考：high） · 希望の思考指定を再現できない/)
  assert.match(fixed, /Auto review：p \/ alpha（思考：指定なし・既定値未確認） · 親の要求ヘッダーを使用/)
})
test('an adapter-materialized effort on a header is not the next selected effort', () => {
  const { state, run } = fixture()
  state.model = { provider: 'p', model: 'alpha' }
  state.header.adapterDefaults = { reasoningEffort: true }
  run('start')
  const text = run('show')
  assert.match(text, /現在の親：p \/ alpha（思考：指定なし・既定値未確認）/)
  assert.match(text, /直近の親要求：p \/ alpha（思考：low） ※思考はアダプターが補完/)
  state.header = undefined
  assert.match(run('show'), /Auto review：根拠なし/)
})
test('matching route IDs do not conceal the source of a child or review choice', () => {
  const { state, run } = fixture()
  state.model = c
  state.header = { config: c }
  state.defaultRoute = c
  assert.match(run('start'), /思考：指定なし・既定値未確認/)
  const text = run('show')
  const row = text.split('希望：比較開始')[0]
  assert.match(row, /直近の親要求：q \/ alpha（思考：記録なし）/)
  assert.match(row, /子Agent：.*指定値と同じ · 子の既定を優先/)
  assert.match(row, /Workflow：.*指定値と同じ · 思考指定は渡さない/)
  assert.match(row, /Auto review：.*指定値と同じ · 親の要求ヘッダーを使用/)
  assert.doesNotMatch(text, /思考：モデル既定|アダプターが補完/)
})
test('a matching Workflow effort comes from the parent, not the fixed candidate', () => {
  const { state, run, session } = fixture()
  run('start')
  run('fix')
  const fixed = () => run('show').split('希望：明示固定')[1].split('希望：比較開始')[0]
  assert.match(fixed(), /Workflow：.*思考：low.*指定値と同じ · 親の思考指定を維持/)
  state.model = { ...a, reasoningEffort: 'high' }
  session.seq++
  const text = fixed()
  assert.match(text, /子Agent：.*思考：low.*指定値と同じ/)
  assert.match(text, /Workflow：.*思考：high.*希望の思考指定を再現できない · 親の思考指定を維持/)
  assert.match(text, /Auto review：.*指定なし・既定値未確認.*親の要求ヘッダーを使用/)
})
test('an incomplete header cannot supply the review example or confirm a default', () => {
  const { state, run } = fixture()
  run('start')
  for (const header of [
    { config: { provider: 'p' } },
    { config: c, adapterDefaults: { reasoningEffort: true } },
    { config: a, adapterDefaults: { reasoningEffort: 'unknown' } },
  ]) {
    state.header = header
    const text = run('show')
    assert.match(text, /直近の親要求：記録不明/)
    assert.match(text, /Auto review：根拠なし/)
    assert.doesNotMatch(text, /アダプターが補完|Auto review：[pq] \//)
    assert.match(text, /Workflow：p \/ alpha/)
  }
  state.header = { config: b }
  assert.match(run('show'), /Auto review：p \/ beta/)
})
test('allowlist, default, and provider registration are sampled again without fallback', () => {
  const { state, run } = fixture()
  run('start')
  state.model = c
  state.allowed = undefined
  state.defaultRoute = b
  assert.match(run('show'), /子Agent：p \/ beta（思考：指定なし・既定値未確認） · 子の既定を優先/)
  assert.match(run('show'), /子の明示選択は許可外/)
  state.allowed = [a]
  assert.doesNotMatch(run('show'), /子の明示選択は許可外/)
  state.providers = ['q']
  assert.match(run('show'), /子Agent：提供元の登録なし/)
  state.providers = []
  assert.match(run('show'), /^提供元の登録なし/)
  state.providers = ['q']
  assert.match(run('show'), /^比較なし/)
})
test('an effort or entitlement mismatch is distinct from a missing provider', () => {
  assert.equal(inspect().snapshot.workflow.status, 'effort')
  assert.equal(inspect({ allowed: [c] }).snapshot.child.status, 'denied')
  assert.equal(inspect({ providers: ['p'] }).fixed.child.status, 'unavailable')
  assert.equal(inspect({ allowed: undefined, current: a }).fixed.child.status, 'denied')
  assert.equal(inspect({ childDefault: c }).inherit.child.status, 'default')
})
test('registry generations and tool composition invalidate captured choices even with the same IDs', () => {
  const { events, run } = fixture()
  for (const invalidate of Object.values(events)) {
    run('start')
    run('fix')
    invalidate()
    assert.match(run('show'), /^比較なし/)
    assert.match(run('fix'), /^比較なし/)
    run('start')
    assert.doesNotMatch(run('show'), /希望：明示固定/)
  }
})
test('a rollback after either fix or show discards the whole comparison', () => {
  for (const command of ['fix', 'fix default', 'show']) {
    const { state, run, session } = fixture()
    run('start')
    state.model = b
    session.seq = 16
    const result = run(command)
    if (command === 'show') assert.match(result, /試算のみ・seq 16 時点/)
    session.seq = 14
    assert.match(run('show'), /^比較なし/)
    session.seq = 17
    assert.match(run('fix'), /^比較なし/)
  }
})
test('a selection, sequence or registration change during show cannot leave a mixed report', () => {
  for (const change of [
    f => { f.state.model = b }, f => { f.state.model = { ...a, provider: 'q' } },
    f => { f.state.model = { ...a, reasoningEffort: 'high' } },
    f => { f.session.seq++ }, f => f.events['llm/adapters-updated'](), f => f.events['tools/change'](),
  ]) {
    const f = fixture()
    f.run('start')
    f.session.requestHeader = () => { change(f); return f.state.header }
    assert.match(f.run('show'), /^照合不可/)
    assert.match(f.run('show'), /^比較なし/)
  }
})
test('a selection change during start or fix never stores the earlier selection', () => {
  for (const command of ['start', 'fix', 'fix default']) {
    const { state, run, ctx } = fixture()
    run('start')
    const list = ctx.llm.listProviders
    ctx.llm.listProviders = () => { state.model = b; return list() }
    assert.match(run(command), /^照合不可/)
    assert.match(run('show'), /^比較なし/)
  }
})
test('a comparison expiring during display is not returned or renewed', t => {
  const { state, run, session } = fixture()
  let now = 0
  t.mock.method(performance, 'now', () => now)
  run('start')
  now = 599_999
  session.requestHeader = () => { now++; return state.header }
  assert.match(run('show'), /^比較なし/)
  assert.match(run('fix'), /^比較なし/)
})
test('foreign or custom presets, forks, replacement agents and active calls cannot use a snapshot', () => {
  for (const change of [
    f => { f.state.preset = 'other' }, f => { f.session.inheritedEventCount = 1 },
    f => { f.provider.continuable = false }, f => { f.provider.inheritsParentContext = true },
    f => { f.provider.agentRouteDefaults = a }, f => { f.provider.capabilities.agentOptions = false },
    f => { f.ctx.agents.get = () => ({ ...f.agent }) }, f => { f.agent.status = 'running' },
    f => { f.state.allowed = [] }, f => { f.state.model = undefined },
  ]) {
    const f = fixture()
    f.run('start')
    change(f)
    assert.match(f.run('show'), /^照合不可/)
  }
})
test('cancelled, expired, reused, and cleared comparisons never recover stale entries', t => {
  const { run, session, agent } = fixture()
  let time = 3
  t.mock.method(performance, 'now', () => time)
  run('start')
  time += 600_000
  assert.match(run('show'), /^比較なし/)
  run('start')
  assert.match(run('show', { signal: AbortSignal.abort() }), /^照合不可/)
  assert.match(run('show'), /^比較なし/)
  run('start')
  agent.session = { ...session }
  assert.match(run('show'), /^比較なし/)
  run('start')
  run('clear')
  assert.match(run('show'), /^比較なし/)
})
test('the command neither samples payloads nor accepts model strings, URLs or arbitrary role instructions', () => {
  const { run, state } = fixture()
  Object.defineProperty(state.header, 'tools', { get: forbidden })
  Object.defineProperty(state.header.config, 'apiKey', { get: forbidden })
  assert.match(run('start'), /^比較開始/)
  assert.match(run('show'), /^モデル継承の比較/)
  assert.match(run('fix PRIVATE_MARKER'), /^\/modelinherit start/)
  assert.match(run('show', { attachments: [{ get contents() { return forbidden() } }] }), /^\/modelinherit start/)
  assert.doesNotMatch(run('show'), /PRIVATE_MARKER|希望：明示固定/)
  assert.equal(selection({ ...a, model: 'https://example.invalid' }), undefined)
  assert.equal(selection({ ...a, provider: 'id\nrole' }), undefined)
  assert.equal(selection({ ...a, reasoningEffort: { high: true } }), undefined)
})
