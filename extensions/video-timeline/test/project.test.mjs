import assert from 'node:assert/strict'
import test from 'node:test'
import { edit, matches, maxCaption, maxClips, maxDurationMs, newProject, openProject, sequence, stamp, webVtt } from '../src/project.js'
import { readProject } from '../src/files.js'

const media = { sha256: 'a'.repeat(64), durationMs: 4100 }
const input = newProject(media)

test('non-destructive split, trim from each end and reorder: source times are not VTT times', () => {
  let p = edit(input, 0, 'split', 1100)
  p = edit(p, 0, 'caption', 'end')
  p = edit(p, 1, 'caption', 'start')
  p = edit(p, 0, 'trim-start', 100)
  p = edit(p, 1, 'trim-end', 3501)
  p = edit(p, 0, 'right')
  assert.deepEqual(input.clips, [{ inMs: 0, outMs: 4100, caption: '' }])
  assert.deepEqual(sequence(p).map(c => [c.inMs, c.outMs, c.start, c.end]),
    [[1100, 3501, 0, 2401], [100, 1100, 2401, 3401]])
  assert.equal(webVtt(openProject(JSON.stringify(p))),
    'WEBVTT\n\n00:00:00.000 --> 00:00:02.401\nstart\n\n00:00:02.401 --> 00:00:03.401\nend\n\n')
})

test('blank clips keep their duration; cue contents are plain text, not markup or extra timings', () => {
  let p = edit(input, 0, 'split', 1)
  p = edit(p, 1, 'caption', '<b>& --> 終了')
  assert.equal(webVtt(p), 'WEBVTT\n\n00:00:00.001 --> 00:00:04.100\n&lt;b&gt;&amp; --&gt; 終了\n\n')
  assert.equal(stamp(3661001), '01:01:01.001')
  assert.throws(() => edit(p, 1, 'caption', 'bad\n\nsecond cue'))
})

test('no invalid ranges, empty clips, out-of-bounds moves or excess clips', () => {
  for (const t of [-1, 0, .3, 4100, 9999, NaN]) assert.throws(() => edit(input, 0, 'split', t))
  assert.throws(() => edit(input, 0, 'left'))
  assert.throws(() => edit(input, 0, 'right'))
  assert.throws(() => edit({ ...input, clips: Array(maxClips).fill(input.clips[0]) }, 0, 'split', 500))
})

test('source identity requires both the file digest and measured duration', () => {
  assert.ok(matches(input, { ...media }))
  assert.ok(!matches(input, { ...media, durationMs: 4099 }))
  assert.ok(!matches(input, { ...media, sha256: 'b'.repeat(64) }))
})

test('unknown schema, arbitrary references and oversized or corrupt inputs fail closed', async () => {
  for (const mutate of [
    p => { p.version = 2 }, p => { p.media.path = 'another.webm' }, p => { p.media.url = 'https://example.invalid/' },
    p => { p.media.durationMs = maxDurationMs + 1 }, p => { p.media.sha256 = 'not-a-digest' },
    p => { p.clips = [] }, p => { p.clips[0].inMs = 4100 }, p => { p.clips[0].outMs = 4101 },
    p => { p.clips[0].caption = 'a'.repeat(maxCaption + 1) }, p => { p.clips[0].caption = 'a\rb' },
  ]) {
    const data = structuredClone(input)
    mutate(data)
    assert.throws(() => openProject(JSON.stringify(data)))
  }
  await assert.rejects(readProject(new Blob([new Uint8Array([0xff])])))
  await assert.rejects(readProject(new Blob([' '.repeat(256 * 1024), JSON.stringify(input)])))
  assert.deepEqual(await readProject(new Blob([JSON.stringify(input)])), input)
})
