import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateWave } from '../lib/wave.js'
import { height, markers, onePinch, providerId, selection, width } from '../src/pinch.js'

function pixels(gap, { size = 6, y = 60, second = true, extra = false } = {}) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const dot = (x, cy = y) => Math.hypot(x - col, cy - row) < size
      const pink = dot(80 - gap / 2) || (extra && dot(15, 25))
      const green = second && dot(80 + gap / 2)
      if (pink || green) data.set(pink ? [245, 35, 162, 255] : [35, 200, 100, 255], (row * width + col) * 4)
    }
  }
  return data
}
const open = markers(pixels(52)), mid = markers(pixels(28)), closed = markers(pixels(14))

test('recognize paired synthetic colours, reject absent, crowded, tiny and clipped dots', () => {
  assert.ok(open.gap > 3.1 && mid.gap > 1.85 && mid.gap < 3 && closed.gap < 1.7)
  for (const rule of [{ size: 2 }, { size: 18 }, { y: 5 }, { second: false }, { extra: true }]) {
    assert.equal(markers(pixels(52, rule)), undefined)
  }
  assert.equal(markers(new Uint8ClampedArray(width * height * 4)), undefined)
})

function feed(detector, rows) {
  return rows.map((pair, i) => detector(pair, i * 100))
}
const spread = Array(5).fill(open)
const contact = [...spread, mid, closed, closed, closed, closed]
test('one stable approach, pinch and release, never a second start', () => {
  const action = feed(onePinch(), [...contact, closed, open, closed, open, open, open, ...contact])
  assert.equal(action.filter(a => a === 'start').length, 1)
  assert.equal(action.filter(a => a === 'stop').length, 1)
  assert.equal(action[11], 'holding')
  assert.equal(action[15], 'stop')
  assert.equal(action.at(-1), 'spent')
})
test('starting closed, jumping directly closed, or a brief twitch cannot record', () => {
  for (const trace of [[...Array(9).fill(closed)], [...spread, ...Array(9).fill(closed)],
    [...spread, mid, closed, closed, open, open]]) assert.ok(!feed(onePinch(), trace).includes('start'))
})
test('occlusion, discontinuities, dropped frames and abrupt scale shifts are not releases', () => {
  const detect = onePinch()
  feed(detect, contact)
  assert.equal(detect(open, 2000), 'discard')
  for (const bad of [undefined, { ...closed, size: 2 }, { ...closed, a: { x: 1, y: 1 } }]) {
    const trace = feed(onePinch(), [...contact, bad, open, open, open])
    assert.equal(trace[contact.length], 'discard')
    assert.ok(!trace.includes('stop'))
  }
})

const steps = ['check', 'verify'].map(kind => ({ kind, status: 'complete' }))
const provider = { id: providerId, name: 'SenseVoiceSmall (INT8)', languages: ['auto', 'ja'],
  location: 'host-local', preparation: { phase: 'ready', steps } }
const catalog = { selection: { mode: 'explicit', providerId, language: 'ja' }, providers: [provider],
  maxDurationSeconds: 80, maxAudioBytes: 640044 }
test('only an explicit, ready local selection, with the tighter duration/byte limit', () => {
  assert.deepEqual(selection(catalog), { language: 'ja', seconds: 10 })
  assert.equal(selection({ ...catalog, maxAudioBytes: 64044 }).seconds, 2)
  assert.equal(selection({ ...catalog, maxDurationSeconds: 3 }).seconds, 3)
  for (const invalid of [{ providers: [] }, { providers: [provider, provider] }, { maxAudioBytes: 3000 },
    { selection: { ...catalog.selection, mode: 'auto' } }, { selection: { ...catalog.selection, language: 'other' } },
    { providers: [{ ...provider, location: 'cloud' }] },
    { providers: [{ ...provider, name: 'Other' }] },
    { providers: [{ ...provider, preparation: { phase: 'ready' } }] },
    { providers: [{ ...provider, preparation: { phase: 'standby', steps: steps.slice(0, 1) } }] },
    { providers: [{ ...provider, preparation: { phase: 'unprepared' } }] }]) {
    assert.equal(selection({ ...catalog, ...invalid }), undefined)
  }
  const waking = { ...catalog, providers: [{ ...provider, preparation: { phase: 'waking', steps } }] }
  assert.equal(selection(waking), undefined)
  assert.equal(selection(waking, true).language, 'ja')
})

test('published WAV validation rejects invalid PCM and oversized durations', () => {
  const wav = Buffer.alloc(32044)
  wav.write('RIFF', 0); wav.write('WAVEfmt ', 8); wav.write('data', 36)
  for (const [at, value] of [[4, 32036], [16, 16], [24, 16000], [28, 32000], [40, 32000]])
    wav.writeUInt32LE(value, at)
  for (const [at, value] of [[20, 1], [22, 1], [32, 2], [34, 16]]) wav.writeUInt16LE(value, at)
  assert.equal(validateWave(wav, 1), 1)
  assert.throws(() => validateWave(wav, .5))
  wav.writeUInt16LE(2, 22)
  assert.throws(() => validateWave(wav, 1))
})
