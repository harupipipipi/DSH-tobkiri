import assert from 'node:assert/strict'
import test from 'node:test'
import { matches, physical, Take } from '../src/capture.js'
import { store } from '../src/artifact.js'

function track(kind = 'video') {
  return { kind, id: 'one', label: 'Source', enabled: true, muted: false, readyState: 'live',
    getSettings: () => ({ displaySurface: 'window', deviceId: 'exact' }) }
}
const stream = (...tracks) => ({ getTracks: () => tracks })

test('exactly one live distinct window, unchanged track and label, not a hint', () => {
  const video = track()
  const rule = { kind: 'video', track: video, label: video.label }
  assert.ok(matches(stream(video), rule))
  assert.equal(matches(stream(track()), rule), false)
  assert.equal(matches(stream(video, track('audio')), rule), false)
  for (const change of [{ label: 'Other' }, { enabled: false }, { muted: true }, { readyState: 'ended' },
    ...['browser', 'monitor', undefined].map(displaySurface => ({ getSettings: () => ({ displaySurface }) }))]) {
    assert.equal(matches(stream(Object.assign(track(), change)), { kind: 'video', label: 'Source' }), false)
  }
})
test('do not interpret default, duplicate stream, or wrong device id as the selected mic', () => {
  const mic = track('audio')
  const spec = { kind: 'audio', deviceId: 'exact', label: mic.label }
  assert.ok(matches(stream(mic), spec))
  assert.equal(matches(stream(mic, track()), spec), false)
  assert.equal(matches(stream(mic), { ...spec, deviceId: 'wrong' }), false)
  for (const deviceId of ['default', 'communications', '']) {
    assert.equal(physical({ kind: 'audioinput', label: mic.label, deviceId }), false)
  }
})
test('double click, idle expiry and delayed permission cannot reopen a take', async () => {
  let resolve, attempts = 0, stops = 0
  const item = new Take(() => true, () => {})
  try {
    const first = item.action('new', 'pending', 'failed', async () => {
      attempts++
      await item.own(new Promise(r => { resolve = r }))
    })
    await item.action('new', 'pending', 'failed', () => { attempts++ })
    assert.equal(attempts, 1)
    item.deadline = -1
    assert.throws(() => item.check())
    item.interrupt()
    resolve(stream({ stop() { stops++ } }))
    await first
    assert.equal(stops, 1)
    assert.equal(item.view.phase, 'interrupted')
  } finally { item.finish('cancel') }
})
test('disconnect after commit never reports the file as discarded', () => {
  for (const [phase, outcome] of [['saving', 'uncertain'], ['saved', 'saved'], ['unknown', 'unknown'], ['failed', 'failed']]) {
    const item = new Take(() => true, () => {})
    item.set(phase, { folder: 'staging', name: 'clip', data: new Blob(['test']) })
    item.interrupt()
    assert.equal(item.view.phase, outcome)
    assert.ok(!item.view.data)
    assert.equal(item.view.folder, 'staging')
  }
})

const fresh = 'DSH-Capture-' + crypto.randomUUID()
const payload = new Blob(['abc'])
const absent = () => { throw new DOMException('', 'NotFoundError') }
const noop = () => {}
function destination(mode) {
  const calls = []
  let complete = false
  const file = {
    async getFile() {
      if (!complete) return new Blob([mode === 'occupied' ? 'already there' : ''])
      return mode === 'changed' ? new Blob(['xyz']) : payload
    },
    async createWritable(options) {
      assert.deepEqual(options, { mode: 'exclusive' })
      return {
        async write(data) {
          calls.push('write')
          assert.equal(data, payload)
          if (mode === 'full') throw new DOMException('', 'QuotaExceededError')
        },
        async abort() { calls.push('abort') },
        async close() {
          calls.push('close')
          if (mode === 'uncertain') throw Error('Lost receipt')
          complete = true
        },
      }
    },
  }
  const sub = {
    async getFileHandle(name, options) {
      assert.equal(name, 'recording.webm')
      if (!complete && !options?.create && mode !== 'file-exists') absent()
      return file
    },
  }
  const directory = {
    name: 'isolated', kind: 'directory',
    async queryPermission() { return mode === 'denied' ? 'denied' : 'granted' },
    async getDirectoryHandle(name, options) {
      if (!complete && !options?.create && mode !== 'folder-exists') absent()
      return sub
    },
  }
  return { directory, calls }
}
test('reject an unapproved path, existing entry, permission loss or collision before writing', async () => {
  for (const mode of ['denied', 'path', 'folder-exists', 'file-exists', 'occupied']) {
    const { directory, calls } = destination(mode)
    const result = await store(directory, mode === 'path' ? '../etc' : fresh, payload, noop, noop)
    assert.equal(result.phase, 'failed')
    assert.equal(calls.includes('write'), false)
  }
})
test('success requires readback and decode; distinguish precommit failure from uncertainty', async () => {
  for (const [mode, expected] of [['ok', 'saved'], ['changed', 'unknown'], ['uncertain', 'unknown'], ['decode', 'unknown'], ['full', 'full']]) {
    const { directory, calls } = destination(mode)
    const result = await store(directory, fresh, payload, noop, data => {
      assert.equal(data, payload)
      if (mode === 'decode') throw Error('Unreadable')
    })
    assert.equal(result.phase, expected)
    assert.deepEqual(calls, ['write', mode === 'full' ? 'abort' : 'close'])
  }
})
test('revocation while preparing output aborts before committing', async () => {
  const { directory, calls } = destination('ok')
  const result = await store(directory, fresh, payload, () => {
    if (calls.includes('write')) throw Error('Lost access')
  }, noop)
  assert.equal(result.phase, 'failed')
  assert.deepEqual(calls, ['write', 'abort'])
})
