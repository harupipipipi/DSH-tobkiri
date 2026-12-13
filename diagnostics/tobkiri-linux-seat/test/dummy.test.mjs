import test from 'node:test'
import assert from 'node:assert/strict'
import { evidence, matchesImage, verifyDummy, withDummy } from '../lib/dummy.mjs'

const signal = () => new AbortController().signal
test('process-local SDL queue, independent pixel validation, normal termination', async () => {
  const { result, fixtureReleased } = await verifyDummy(signal())
  const expected = { delivered: true, effectObserved: true, postconditionVerified: true }
  assert.deepEqual(result.focus, expected)
  assert.deepEqual(result.text, expected)
  assert.equal(new Set(result.frameHashes).size, 3)
  assert.equal(fixtureReleased, true)
})

test('cross-window, no observation, stale observation, wrong order, overlapping request and reuse denied', async () => {
  let disposed
  const a = await withDummy('sdl-dummy', signal(), async ({ target, request }) => {
    disposed = () => request(target, 'frame')
    await assert.rejects(request(target, 'click'), /stale-observation/)
    const pending = request(target, 'frame')
    await assert.rejects(request(target, 'frame'), /busy/)
    const initial = await pending
    await assert.rejects(request(target, 'text', initial), /unsupported-action/)
    await assert.rejects(request({ ...target }, 'click', initial), /wrong-target/)
    const b = await withDummy('sdl-dummy', signal(), async other => {
      const second = await other.request(other.target, 'frame')
      await assert.rejects(other.request(target, 'click', initial), /wrong-target/)
      await assert.rejects(other.request(other.target, 'click', initial), /stale-observation/)
      assert.ok(matchesImage(second, 'empty'))
    })
    assert.equal(b.fixtureReleased, true)
    const receipt = await request(target, 'click', initial)
    await assert.rejects(request(target, 'click', initial), /stale-observation/)
    const next = await request(target, 'frame')
    await assert.rejects(request(target, 'text', initial), /stale-observation/)
    assert.equal(evidence(initial, receipt, next, 'focus').postconditionVerified, true)
    assert.equal(evidence(initial, receipt, { ...next, owner: {} }, 'focus').postconditionVerified, false)
    assert.deepEqual(evidence(initial, receipt, { ...next, rgba: initial.rgba }, 'focus'),
      { delivered: true, effectObserved: false, postconditionVerified: false })
    const wrong = Buffer.from(next.rgba, 'base64')
    wrong[0] ^= 1
    assert.deepEqual(evidence(initial, receipt, { ...next, rgba: wrong.toString('base64') }, 'focus'),
      { delivered: true, effectObserved: true, postconditionVerified: false })
  })
  assert.ok(a.fixtureReleased)
  await assert.rejects(disposed(), /closed/)
})

test('no fallback driver; abort before startup, while idle and with a queued event all close the fixture', async () => {
  await assert.rejects(withDummy('default', signal(), assert.fail), /unsupported-fixture/)
  await assert.rejects(withDummy('sdl-dummy', AbortSignal.abort(), assert.fail), { name: 'AbortError' })
  for (const phase of ['idle', 'pending', 'queued']) {
    const control = new AbortController()
    let after
    await assert.rejects(withDummy('sdl-dummy', control.signal, async ({ target, request }) => {
      after = () => request(target, 'frame')
      if (phase === 'idle') return control.abort()
      const first = await request(target, 'frame')
      const sending = request(target, 'click', first)
      if (phase === 'queued') await sending
      control.abort()
      await sending
    }), { name: 'AbortError' })
    // withDummy only propagates AbortError after the helper acknowledged
    // destruction and exited normally. Otherwise it reports unconfirmed release.
    await assert.rejects(after(), /closed/)
  }
})
