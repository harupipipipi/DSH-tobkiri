import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { openSurface } from '../src/surface.js'
import { record } from '../src/record.js'
import { example, registerProof, proofJson, proofOwner } from '../src/example.js'
import { apply } from '../index.js'

const raw = readFileSync(new URL('../sample.json', import.meta.url), 'utf8')
const renderer = { api: 'standard/1', kinds: ['choice', 'display', 'status', 'stop'] }
const change = fn => {
  const doc = JSON.parse(raw)
  fn(doc)
  return JSON.stringify(doc)
}
const choice = view => view.parts.find(p => p.kind === 'choice')

function fixture() {
  let now = 100
  const clock = () => now
  const original = example('running', now)
  const control = { calls: 0, state: original.snapshot() }
  const owner = {
    snapshot: () => control.state,
    resolve(intent, epoch, time) {
      control.calls++
      return original.resolve(intent, epoch, time)
    },
  }
  return { owner, control, clock, set: value => { now = value },
    open: (json = raw) => openSurface(json, owner, renderer, clock) }
}

test('semantic transcript captures choices, receipt and rollback without changing the definition', () => {
  const { initial, attempts: [a, b] } = record(raw, ['all', 'draft'])
  assert.deepEqual(initial.source, JSON.parse(raw).source)
  assert.equal(initial.parts[1].current, 5)
  assert.deepEqual(choice(initial).options.map(o => o.id), ['cover', 'all', 'draft'])
  assert.equal(choice(a.beforeReply).enabled, false)
  assert.equal(choice(a.beforeReply).selected, 'all')
  assert.deepEqual(a.outcome, { kind: 'selected', widget: 'booklet-proof', sourceId: 'example.proof',
    version: 1, target: 'booklet', revision: 7, operation: 'example.range', contract: 'range/1', value: 'all' })
  assert.equal(choice(b.beforeReply).selected, 'draft')
  assert.deepEqual(b.outcome, { kind: 'error', code: 'denied' })
  assert.deepEqual(b.after, a.after)
  assert.equal(choice(initial).selected, 'cover')
})

test('a display-only or stop-only definition cannot manufacture a choice operation', () => {
  const { open, control } = fixture()
  for (const kind of ['display', 'status', 'stop']) {
    const surface = open(change(d => { d.parts = d.parts.filter(p => p.kind === kind) }))
    assert.equal(surface.view().parts.length, 1)
    assert.deepEqual(surface.choose('all'), { kind: 'unsupported', code: 'read-only' })
    if (kind === 'stop') assert.equal(surface.view().parts[0].enabled, false)
  }
  assert.equal(control.calls, 0)
})

test('fixed JSON grammar rejects executable fields, markup, extra authority, duplicate keys and unbounded data', () => {
  const { open, control } = fixture()
  for (const field of ['css', 'html', 'svg', 'url', 'import', 'callback', 'handler', 'permissions', 'enabled', 'approval']) {
    const json = change(d => { d.parts[2][field] = 'not allowed' })
    assert.equal(open(json).view().kind, 'error')
  }
  for (const title of ['<b>unexpected</b>', 'https://example.invalid', 'url(data:x)', 'color:red', 'a'.repeat(181)]) {
    assert.equal(open(change(d => { d.parts[0].title = title })).view().kind, 'error')
  }
  for (const json of [null, {}, 'false', 'bad', '[]', '{"__proto__":{}}', ' '.repeat(8193), '合'.repeat(3000),
    raw.replace('"id":', '"id":"extra","id":'), raw.replace('"title":', '"ti\\u0074le":"extra","title":'),
    change(d => { d.parts[1] = d.parts[0] }), change(d => { d.parts = [] })]) {
    assert.equal(open(json).view().kind, 'error')
  }
  assert.equal(control.calls, 0)
})

test('version, renderer and pattern mismatch stay unsupported, never use a generic fallback', () => {
  const { open } = fixture()
  for (const [mutate, code] of [
    [d => { d.schema = 'tobkiri.surface/2' }, 'schema-version'],
    [d => { d.renderer = 'other/1' }, 'renderer'],
    [d => { d.parts[1].kind = 'other' }, 'pattern'],
  ]) assert.deepEqual(open(change(mutate)).view(), { kind: 'unsupported', code })
  for (const adapter of [null, {}, { ...renderer, api: 'other/1' }, { ...renderer, kinds: ['display'] }]) {
    assert.equal(openSurface(raw, example(), adapter).view().kind, 'unsupported')
  }
})

test('exact registered source, target, revision, action and contract required; collision denied', () => {
  const { open, control } = fixture()
  for (const patch of [{ id: 'missing' }, { target: 'other' }, { revision: 8 }, { version: 2 }]) {
    const json = change(d => Object.assign(d.source, patch))
    assert.deepEqual(open(json).choose('all'), { kind: 'unsupported', code: 'binding' })
  }
  for (const patch of [{ operation: 'other' }, { contract: 'range/2' },
    { operation: 'example.stop', contract: 'stop/1' }]) {
    const json = change(d => Object.assign(d.parts[2], patch))
    assert.deepEqual(open(json).choose('all'), { kind: 'unsupported', code: 'operation' })
  }
  const [action] = control.state.actions
  control.state.actions = [...control.state.actions, action]
  assert.deepEqual(open().choose('all'), { kind: 'unsupported', code: 'operation' })
  assert.equal(control.calls, 0)
})

test('failed, empty, waiting, loading, done and disabled sources are distinct; no writable fallback', () => {
  for (const phase of ['failed', 'empty', 'waiting', 'loading', 'done', 'disabled']) {
    const { initial, attempts } = record(raw, ['all'], example(phase))
    assert.equal(initial.code, phase)
    assert.equal(initial.kind, phase === 'failed' ? 'error' : 'ready')
    assert.equal(choice(initial).enabled, false)
    if (phase === 'empty') assert.deepEqual(choice(initial).options, [])
    assert.deepEqual(attempts[0].outcome, { kind: 'unsupported', code: 'read-only' })
  }
})

test('an expired capture cannot extend itself; an earlier owner deadline is respected', () => {
  const { set, open, control } = fixture()
  const original = open()
  const first = original.choose('all')
  control.state.expiresAt += 999
  set(300100)
  assert.deepEqual(original.complete(first.token), { kind: 'unsupported', code: 'expired' })
  const shortened = open()
  control.state.expiresAt = 300110
  const second = shortened.choose('all')
  control.state.expiresAt = 990000
  set(300110)
  assert.deepEqual(shortened.complete(second.token), { kind: 'unsupported', code: 'expired' })
  assert.equal(control.calls, 0)
})

test('revocation or deletion removes pending authority; no old receipt crosses a replacement', () => {
  for (const mutate of [
    c => { c.state.phase = 'disabled' },
    c => { c.state.actions = c.state.actions.map(a => ({ ...a, enabled: false })) },
    c => { c.state.instance = {} },
    c => { c.state.source = { ...c.state.source, revision: 8 } },
    c => { c.state = null },
  ]) {
    const { open, control } = fixture()
    const surface = open()
    const { token } = surface.choose('all')
    mutate(control)
    assert.equal(surface.complete(token).kind, 'unsupported')
    assert.equal(control.calls, 0)
  }
  const { open, control } = fixture()
  const surface = open()
  const { token } = surface.choose('all')
  control.state.phase = 'disabled'
  assert.equal(surface.view().busy, false)
  control.state.phase = 'running'
  assert.equal(surface.complete(token).code, 'stale')
  assert.equal(surface.choose('all').kind, 'unsupported')
  const ex = example()
  const view = openSurface(raw, ex, renderer)
  const held = view.choose('all')
  ex.remove()
  assert.deepEqual(view.complete(held.token), { kind: 'unsupported', code: 'removed' })
})

test('widget and session occurrences, snapshots and pending tokens never alias', () => {
  const { open, control } = fixture()
  const a = open(), b = open()
  const frame = a.view()
  frame.source.target = 'unrelated'
  choice(frame).options[0].id = 'unrelated'
  assert.deepEqual(a.view(), b.view())
  assert.equal(a.choose('unrelated').kind, 'error')
  const { token } = a.choose('all')
  assert.equal(a.choose('draft').kind, 'unsupported')
  assert.equal(b.complete(token).code, 'stale')
  assert.equal(a.complete({}).code, 'stale')
  assert.equal(a.complete(token).kind, 'selected')
  assert.equal(a.complete(token).code, 'stale')
  assert.equal(choice(b.view()).selected, 'cover')
  const inFlight = a.choose('cover')
  a.close()
  assert.equal(a.complete(inFlight.token).code, 'stale')
  assert.equal(a.view().kind, 'unsupported')
  assert.equal(control.calls, 1)
})

test('malformed or replaced results roll back; withdrawn bindings cannot publish after decision', () => {
  for (const patch of [{ kind: 'unknown' }, { widget: 'other' }, { operation: 'bad' },
    { sourceId: 'unknown' }, { contract: 'range/2' }, { target: 'other' }, { revision: 8 },
    { value: 'cover' }, { version: 0 }, { extra: true }]) {
    const { open, owner } = fixture()
    owner.resolve = intent => ({ kind: 'selected', ...intent, ...patch })
    const surface = open()
    assert.deepEqual(surface.complete(surface.choose('all').token), { kind: 'error', code: 'outcome' })
    assert.equal(choice(surface.view()).selected, 'cover')
  }
  const { open, owner, control } = fixture()
  owner.resolve = intent => {
    control.state = null
    return { kind: 'selected', ...intent }
  }
  const surface = open()
  assert.equal(surface.complete(surface.choose('all').token).code, 'removed')
})

test('invalid status, attention and options are errors; attention can clear without recreating the widget', () => {
  for (const patch of [{ attention: { tone: 'red', effect: 'pulse', label: 'bad' } },
    { attention: { tone: 'info', effect: 'blink', label: 'bad' } }, { elapsed: -1 },
    { current: 9 }, { phase: 'nope' }, { selected: 'missing' }, { options: [] }]) {
    const { open, control } = fixture()
    Object.assign(control.state, patch)
    assert.equal(open().view().kind, 'error')
  }
  const { open, control } = fixture()
  const surface = open()
  assert.equal(surface.view().parts[1].attention.tone, 'info')
  control.state.attention = null
  assert.equal(surface.view().parts[1].attention, null)
})

test('Host entry registers nothing; actual client has no tools, script loading, network or persistence', () => {
  apply(new Proxy({}, { get() { throw Error('Unexpected Host access') } }))
  const code = readFileSync(new URL('../src/client.jsx', import.meta.url), 'utf8')
  assert.doesNotMatch(code, /innerHTML|fetch\(|XMLHttpRequest|WebSocket|import\(|eval\(|\.tools\b|\.remote\b|localStorage/)
  assert.match(code, /'sidebar\.right\.pane\.tab'/)
})

test('registered status is opt-in, scoped to one live binding, observable and read-only', () => {
  const binding = { sessionId: 'one' }
  let active = binding, generation = { id: 1 }, entry, calls = 0
  const ctx = {
    connection: { isLoopback: true, generation: { getSnapshot: () => generation } },
    sessions: { binding: () => active },
    uiSession: { provide(spec) { entry = spec; return () => { entry = undefined } } },
  }
  assert.equal(registerProof(ctx, undefined), undefined)
  const publisher = registerProof(ctx, binding)
  const source = entry.resolve(binding).props.tobkiriSurfaceProof
  const current = () => proofOwner(source.getSnapshot(), 'one', generation)
  const unsubscribe = source.subscribe(() => calls++)
  assert.equal(current(), undefined)
  publisher.publish(1)
  assert.equal(record(proofJson, [], current()).initial.parts[0].current, 1)
  assert.equal(proofOwner(source.getSnapshot(), 'two', generation), undefined)
  assert.equal(entry.resolve({ ...binding }).props.tobkiriSurfaceProof.getSnapshot(), null)
  publisher.publish(2)
  const result = record(proofJson, ['all'], current())
  assert.equal(result.initial.code, 'done')
  assert.deepEqual(result.attempts[0].outcome, { kind: 'unsupported', code: 'read-only' })
  assert.equal(calls, 2)
  unsubscribe()
  for (const args of [[1, 2], [1, 1, 2], [null]]) {
    publisher.publish(...args)
    assert.equal(current(), undefined)
    publisher.publish(1)
  }
  const previous = source.getSnapshot()
  generation = { id: 2 }
  assert.equal(proofOwner(previous, 'one', generation), undefined)
  assert.equal(current(), undefined)
  publisher.dispose()
  assert.equal(entry, undefined)
  assert.equal(calls, 2)
  const next = registerProof(ctx, binding)
  const other = entry.resolve(binding).props.tobkiriSurfaceProof
  next.publish(2)
  active = { ...binding }
  assert.equal(other.getSnapshot(), null)
  assert.equal(registerProof(ctx, binding), undefined)
  next.dispose()
  const last = registerProof(ctx, active)
  const bound = entry.resolve(active).props.tobkiriSurfaceProof
  last.publish(1)
  assert.equal(bound.getSnapshot().step, 1)
  last.disable()
  last.publish(2)
  assert.equal(bound.getSnapshot(), null)
  last.dispose()
})

function localCheck() {
  const binding = { sessionId: 'one' }
  let active = binding, generation = { id: 1 }, entry
  const ctx = {
    connection: { isLoopback: true, generation: { getSnapshot: () => generation } },
    sessions: { binding: () => active },
    uiSession: { provide(spec) { entry = spec; return () => { entry = undefined } } },
  }
  const publisher = registerProof(ctx, binding)
  const feed = entry.resolve(binding).props.tobkiriSurfaceProof
  assert.equal(feed, publisher.source)
  const owner = () => proofOwner(feed.getSnapshot(), 'one', generation, feed)
  return { publisher, feed, owner, rebind() { active = { ...binding } }, reconnect() { generation = { id: 2 } } }
}

test('only the selected local check produces its immutable, read-only transcript', () => {
  const { publisher, feed, owner } = localCheck()
  assert.equal(publisher.checkSelected('other'), undefined)
  assert.equal(feed.getSnapshot(), null)
  const seen = []
  let parsed
  const off = feed.subscribe(() => {
    const current = owner()
    if (!parsed) {
      parsed = current
      publisher.publish(2)
      assert.equal(parsed.snapshot().phase, 'running')
    }
    const frame = openSurface(current.json, current, renderer).view()
    const { initial, attempts } = record(current.json, ['all'], current)
    assert.deepEqual(frame, initial)
    assert.equal(attempts[0].outcome.code, 'read-only')
    assert.equal(current.snapshot().instance, feed.getSnapshot())
    assert(Object.isFrozen(feed.getSnapshot()))
    seen.push([feed.getSnapshot().event, frame.code, frame.parts[0].current])
  })
  publisher.checkSelected('fixed-booklet')
  publisher.checkSelected('fixed-booklet')
  assert.deepEqual(seen, [['parsed', 'running', 1], ['validated', 'done', 2]])
  assert.equal(parsed.snapshot(), null)
  const done = owner()
  assert.equal(done.snapshot().instance.pages, 3)
  off()
  publisher.dispose()
  assert.equal(done.snapshot(), null)
})

test('withdrawal or replacement between parsing and validation does not complete', () => {
  for (const change of [x => x.publisher.disable(), x => x.publisher.dispose(), x => x.rebind(), x => x.reconnect()]) {
    const x = localCheck()
    let parsed
    const off = x.feed.subscribe(() => {
      if (parsed) return
      parsed = x.owner()
      change(x)
    })
    x.publisher.checkSelected('fixed-booklet')
    off()
    assert.equal(x.feed.getSnapshot(), null)
    assert.equal(parsed.snapshot(), null)
  }
})

test('missing terminal evidence and failed stages cannot report local success', () => {
  const read = (event, pages) => {
    const value = Object.freeze({ id: 'booklet.check', version: 1, revision: 1, target: 'fixed-booklet',
      sessionId: 'one', generation: 1, event, pages, elapsed: 0 })
    return proofOwner(value, 'one', { id: 1 }, { getSnapshot: () => value })
  }
  for (const args of [['validated', null], ['validated', 2], ['unknown', 3], ['parsed', 3]]) {
    assert.equal(read(...args), undefined)
  }
  for (const [event, n] of [['invalid-json', 0], ['invalid-booklet', 1]]) {
    const owner = read(event, null)
    const { initial } = record(owner.json, [], owner)
    assert.deepEqual([initial.kind, initial.code, initial.parts[0].current], ['error', 'failed', n])
  }
})
