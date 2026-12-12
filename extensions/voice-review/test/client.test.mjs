import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { setImmediate as settle } from 'node:timers/promises'
import * as host from '../lib/index.js'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const pkg = JSON.parse(read('package.json'))
const open = '確認つき音声入力', start = '録音開始', stop = '停止して認識', cancel = '取り消して破棄'
const insert = 'カーソル位置に挿入', append = '末尾に追加', replace = '選択範囲を置換', refresh = '位置を取り直す'
const providerId = 'sensevoice-local'
const reply = { ok: true, value: { text: 'synthetic' } }

// Host-free exercise of the shipped client. The only allowed capture returns
// synthetic samples. Real microphones, recognition APIs and models are absent.
function mount(t) {
  let bundle, component, hooks = [], index, cleanup
  const calls = { mic: 0, stops: 0, checks: 0, requests: [], writes: [], forbidden: 0 }
  const forbidden = () => { calls.forbidden++; throw Error('unexpected side effect') }
  const window = Object.assign(new EventTarget(), {
    isSecureContext: true, location: { hostname: '127.0.0.1' }, __ModuleLoader__: { load: b => { bundle = b } },
    fetch: forbidden, SpeechRecognition: forbidden, webkitSpeechRecognition: forbidden,
  })
  window.top = window
  const document = new EventTarget()
  const track = Object.assign(new EventTarget(), {
    readyState: 'live', label: 'synthetic', stop() { this.readyState = 'ended' },
  })
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const service = {
    media: async () => stream, recognize: async () => reply, isLoopback: true,
    selection: { providerId, language: 'ja', mode: 'explicit' },
    provider: { id: providerId, location: 'host-local', languages: ['auto', 'ja', 'en'], preparation: { phase: 'standby' } },
  }
  class MediaRecorder {
    start() { this.state = 'recording' }
    stop() {
      calls.stops++
      this.state = 'inactive'
      this.ondataavailable?.({ data: new Blob(['synthetic']) })
      this.onstop?.()
    }
  }
  class OfflineAudioContext {
    async decodeAudioData() {
      const samples = Float32Array.of(0.25, -0.5)
      return { length: samples.length, sampleRate: 16000, getChannelData: () => samples }
    }
  }
  const navigator = { mediaDevices: { getUserMedia() { calls.mic++; return service.media() } } }
  const timers = new Map()
  const schedule = (fn, ms) => { timers.set(fn, ms); return fn }
  const clear = fn => timers.delete(fn)
  vm.runInNewContext(read(pkg.exports['./client']), {
    window, document, navigator, Blob, AbortController, btoa, TextEncoder, MediaRecorder, OfflineAudioContext,
    setTimeout: schedule, clearTimeout: clear, setInterval: schedule, clearInterval: clear, fetch: forbidden,
  })
  host.apply(new Proxy({}, { get: forbidden }))
  assert.equal(bundle.id, pkg.name)
  const plugin = bundle.factory(key => {
    assert.equal(key, 'react')
    return {
      createElement: (tag, props, ...children) => ({ tag, props, children: children.flat() }),
      useRef(init) { return hooks[index++] ??= { current: init } },
      useState(init) {
        const i = index++, owner = hooks
        return [owner[i] ??= init, value => { owner[i] = value }]
      },
      useLayoutEffect(fn) { if (!cleanup) cleanup = fn() },
    }
  })
  const remote = {
    $host: service,
    speech: {
      prepare: forbidden, configure: forbidden,
      async catalog() {
        calls.checks++
        return { ok: true, value: { selection: service.selection, providers: [service.provider],
          maxAudioBytes: 320044, maxDurationSeconds: 15 } }
      },
      transcribe(request, signal) {
        calls.requests.push({ request, signal })
        return service.recognize()
      },
    },
  }
  plugin.apply({ inject(keys, apply) {
    assert.deepEqual([...keys], ['remote', 'remote.speech', 'slots'])
    apply({ remote, effect: fn => fn(), slots: {
      inject: (slot, fn) => fn(),
      register(options, body) {
        assert.equal(options.name, 'conversation.input.dock')
        assert.equal(options.id, 'tobkiri-voice-review')
        component = body
      },
    } })
  } })
  const input = { draft: 'ABCDEF', draftRev: 1, occurrences: [], phase: 'plain' }
  const target = { start: 2, end: 2 }
  const inputActions = {
    setDraft: forbidden, submit: forbidden, persistDraft: forbidden,
    captureInsertion: () => ({ ...target, draftRev: input.draftRev }),
    insertText(text, span) {
      if (span.draftRev !== input.draftRev || service.refuse) return false
      calls.writes.push({ text, ...span })
      input.draft = input.draft.slice(0, span.start) + text + input.draft.slice(span.end)
      input.draftRev++
      return true
    },
  }
  const session = { sessionId: 'A' }
  const props = {
    sessionId: 'A', session, input, inputActions,
    useSessions: select => select({ byId: { A: { retainedBy: { mainView: 1 } } } }),
    usePanelInfo: select => select({ activePanelId: null }),
  }
  function unmount() { cleanup?.(); cleanup = undefined; hooks = [] }
  t.after(() => { unmount(); assert.equal(calls.forbidden, 0); assert.equal(timers.size, 0) })
  const walk = tree => tree && typeof tree === 'object' ? [tree, ...tree.children.flatMap(walk)] : []
  function nodes() {
    const view = component(props)
    if (!view) { unmount(); return [] }
    assert.equal(view.props.key, props.sessionId)
    index = 0
    return walk(view.tag(view.props))
  }
  const button = name => nodes().find(n => n.tag === 'button' && n.children[0] === name)?.props
  const click = name => {
    const b = button(name)
    assert.ok(b, 'missing ' + name)
    assert.equal(b.type, 'button')
    assert.equal(b.disabled, false)
    return b.onClick()
  }
  const field = () => nodes().find(n => n.tag === 'textarea')?.props
  const check = () => nodes().find(n => n.tag === 'input').props.onChange({ target: { checked: true } })
  const record = () => { click(open); check(); return click(start) }
  const review = async () => { await record(); click(stop); await settle() }
  return { calls, input, target, service, window, document, props, track, stream, timers,
    nodes, click, check, button, field, record, review, unmount }
}

test('consent and stop precede recognition, which leaves the draft untouched until explicit insertion', async t => {
  const ui = mount(t)
  ui.click(open)
  assert(ui.button(start).disabled)
  assert.equal(ui.calls.checks + ui.calls.mic, 0)
  ui.check()
  await ui.click(start)
  assert.equal(ui.calls.requests.length, 0)
  ui.click(stop)
  await settle()
  assert.equal(ui.track.readyState, 'ended')
  assert.equal(ui.calls.checks, 2)
  const { request } = ui.calls.requests[0]
  assert.equal(request.providerId, providerId)
  assert.equal(request.language, 'ja')
  const wave = Buffer.from(request.audioBase64, 'base64')
  assert.equal(wave.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wave.readUInt32LE(24), 16000)
  assert.equal(wave.readInt16LE(44), 8192)
  assert.equal(ui.field().value, 'synthetic')
  assert.equal(ui.calls.writes.length, 0)
  ui.field().onChange({ target: { value: '/text\nedited' } })
  const once = ui.button(insert).onClick
  once(); once()
  assert.equal(ui.input.draft, 'AB/text\neditedCDEF')
  assert.equal(ui.calls.writes.length, 1)
})

for (const [mode, result] of [[append, 'ABCDEFsynthetic'], [replace, 'ABsyntheticEF'], ['選択範囲の前に挿入', 'ABsyntheticCDEF']]) {
  test(mode + ' does only the chosen edit', async t => {
    const ui = mount(t)
    ui.target.end = 4
    await ui.review()
    ui.click(mode)
    assert.equal(ui.input.draft, result)
  })
}

test('cursor-only movement and a changed revision both require explicit retargeting', async t => {
  const ui = mount(t)
  await ui.review()
  assert(ui.button(replace).disabled)
  ui.target.start = ui.target.end = 4
  ui.click(insert)
  assert(ui.button(insert).disabled)
  ui.click(refresh)
  ui.input.draft = 'now changed'
  ui.input.draftRev++
  assert(ui.button(append).disabled)
  ui.click(refresh)
  assert.equal(ui.calls.writes.length, 0)
  ui.click(insert)
  assert.equal(ui.input.draft, 'now syntheticchanged')
})

test('append counts a reference as one; a refused edit retains the review', async t => {
  const ui = mount(t)
  ui.input.occurrences = [{ length: 3, offset: 2 }]
  await ui.review()
  ui.service.refuse = true
  ui.click(append)
  assert.equal(ui.field().value, 'synthetic')
  assert(ui.button(append).disabled)
  ui.service.refuse = false
  ui.click(refresh); ui.click(append)
  assert.equal(ui.calls.writes[0].start, 4)
})

test('no cloud, automatic, remote Host or unprepared path can request a microphone', async t => {
  for (const mutate of [
    ui => { ui.service.provider.location = 'cloud' },
    ui => { ui.service.provider.preparation.phase = 'unprepared' },
    ui => { ui.service.selection.mode = 'auto' },
    ui => { ui.service.selection.providerId = 'other' },
    ui => { ui.service.selection.language = 'unavailable' },
    ui => { ui.service.isLoopback = false },
    ui => { ui.window.location.hostname = 'host.invalid' },
  ]) {
    const ui = mount(t)
    mutate(ui)
    ui.click(open)
    if (ui.nodes().some(n => n.tag === 'input')) { ui.check(); await ui.click(start) }
    assert(ui.button(start).disabled)
    assert.equal(ui.calls.mic + ui.calls.requests.length, 0)
  }
})

test('changed provider before stop, cancellation and permission denial never transcribe', async t => {
  for (const scenario of ['provider', 'cancel', 'denied', 'hidden', 'timeout']) {
    const ui = mount(t)
    if (scenario === 'denied') ui.service.media = () => Promise.reject({ name: 'NotAllowedError' })
    await ui.record()
    if (scenario === 'provider') { ui.service.selection.mode = 'auto'; ui.click(stop) }
    if (scenario === 'cancel') ui.click(cancel)
    if (scenario === 'hidden') { ui.document.hidden = true; ui.document.dispatchEvent(new Event('visibilitychange')) }
    if (scenario === 'timeout') [...ui.timers].find(([, ms]) => ms === 10000)[0]()
    await settle()
    if (scenario !== 'denied') assert.equal(ui.track.readyState, 'ended')
    assert.equal(ui.calls.requests.length + ui.calls.writes.length, 0)
  }
})

test('late microphone permission releases tracks after cancellation', async t => {
  const ui = mount(t), wait = Promise.withResolvers()
  ui.service.media = () => wait.promise
  const opening = ui.record()
  await settle()
  ui.click(cancel)
  wait.resolve(ui.stream)
  await opening
  assert.equal(ui.track.readyState, 'ended')
  assert.equal(ui.calls.requests.length, 0)
})

test('discard, Session switch or unmount aborts late recognition', async t => {
  for (const action of ['cancel', 'switch', 'unmount']) {
    const ui = mount(t), wait = Promise.withResolvers()
    ui.service.recognize = () => wait.promise
    await ui.review()
    if (action === 'cancel') ui.click(cancel)
    if (action === 'switch') { ui.props.sessionId = 'B'; assert.equal(ui.nodes().length, 0) }
    if (action === 'unmount') ui.unmount()
    assert(ui.calls.requests[0].signal.aborted)
    wait.resolve(reply)
    await settle()
    assert.equal(ui.calls.writes.length, 0)
    assert.equal(ui.field(), undefined)
  }
})
