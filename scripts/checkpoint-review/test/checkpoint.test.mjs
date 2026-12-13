import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, linkSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import Fs from '@deepseek-ai/dsh-fs-local'
import { createCheckpoint, names } from '../checkpoint.js'
import { run } from '../cli.js'

const read = (api, name = 'trial.json') => readFileSync(join(api.root, name), 'utf8')
const originals = api => Object.fromEntries(names.map(name => [name, read(api, name)]))
const preview = api => api.preview('preview ' + api.planId)
const commit = (api, review) => api.apply(review, 'copy ' + review.digest)
const hash = text => createHash('sha256').update(text).digest('hex')
async function fixture(t) {
  const api = await createCheckpoint(names)
  t.after(async () => {
    await api.close()
    // Only the test owns the replacements it created; the app must not delete them.
    rmSync(api.root, { recursive: true, force: true })
  })
  return api
}

test('only all three fixed labels; no paths, aliases, duplicate, missing or fourth input', async () => {
  for (const value of [undefined, [], [...names, 'x'], names.slice(1), ['../intro.txt', ...names.slice(1)],
    [names[0], names[0], names[1]], ['--yes', ...names.slice(1)], names.join(' ')]) {
    await assert.rejects(createCheckpoint(value), /selection/)
  }
})

test('pending → review → guarded publication; three original bytes and versions stay pinned', async t => {
  const api = await fixture(t)
  const base = originals(api)
  assert.equal(api.state, 'pending')
  assert.equal(api.plan.limits.executions, 0)
  assert.equal(api.planId, hash(JSON.stringify(api.plan)))
  for (const item of api.plan.manifest) {
    assert.equal(item.sha256, hash(base[item.name]))
    assert.equal(item.bytes, Buffer.byteLength(base[item.name]))
    assert.match(item.generation, /^[0-9a-f]{64}$/)
  }
  await assert.rejects(api.apply({}, 'copy'), /not-in-review/)
  const review = preview(api)
  assert.equal(api.state, 'review')
  assert.deepEqual(JSON.parse(read(api)), base)
  assert.deepEqual(review.changes.map(c => c.before), Object.values(base))
  assert.throws(() => { review.changes[0].after = '' }, TypeError)
  assert.throws(() => { api.plan.manifest.length = 0 }, TypeError)
  const receipt = await commit(api, review)
  assert.deepEqual(receipt, { run: api.plan.run, review: review.digest, sha256: hash(read(api)), state: 'copied' })
  assert.deepEqual(JSON.parse(read(api)), {
    'intro.txt': 'タイトル: 試験用\n', 'body.txt': '本文: 例文を確認\n', 'end.txt': '結び: 確認済み\n',
  })
  assert.deepEqual(originals(api), base)
  assert.equal(await api.close(), 'removed')
  assert.equal(await api.close(), 'removed')
  assert.equal(existsSync(api.root), false)
})

test('wrong plan or review confirmation is terminal; neither stage implicitly authorizes the next', async t => {
  const api = await fixture(t), other = await fixture(t)
  assert.throws(() => api.preview('preview ' + other.planId), /not-confirmed/)
  assert.throws(() => preview(api), /not-pending/)
  const review = preview(other)
  await assert.rejects(other.apply(review, 'copy ' + other.planId), /not-confirmed/)
  await assert.rejects(commit(other, review), /not-in-review/)
  for (const lab of [api, other]) assert.deepEqual(JSON.parse(read(lab)), originals(lab))
})

test('a second run with the same recipe cannot reuse a result (including after close)', async t => {
  const api = await fixture(t), old = preview(api)
  await api.close()
  const newer = await fixture(t), now = preview(newer)
  assert.equal(api.plan.recipe, newer.plan.recipe)
  assert.notEqual(old.run, now.run)
  assert.notEqual(old.digest, now.digest)
  await assert.rejects(newer.apply(old, 'copy ' + now.digest), /foreign-result/)
  assert.deepEqual(JSON.parse(read(newer)), originals(newer))
})

test('untrusted reconstructed or modified results are never accepted', async t => {
  for (const edit of [false, true]) {
    const api = await fixture(t), review = preview(api), clone = structuredClone(review)
    if (edit) clone.changes[0].after = clone.changes[2].after
    await assert.rejects(commit(api, clone), /foreign-result/)
    assert.deepEqual(JSON.parse(read(api)), originals(api))
  }
})

for (const stage of ['plan', 'review']) {
  test(`expiry at the ${stage} boundary blocks publication`, async t => {
    const api = await fixture(t)
    const review = stage === 'review' && preview(api)
    t.mock.method(Date, 'now', () => api.plan.expires)
    if (review) await assert.rejects(commit(api, review), /expired/)
    else assert.throws(() => preview(api), /expired/)
    assert.equal(api.state, 'blocked')
    assert.deepEqual(JSON.parse(read(api)), originals(api))
  })
  test(`cancelling ${stage} cannot be undone by a late answer`, async t => {
    const api = await fixture(t), review = stage === 'review' && preview(api)
    api.cancel()
    if (review) await assert.rejects(commit(api, review), /not-in-review/)
    assert.throws(() => preview(api), /not-pending/)
    assert.equal(api.state, 'cancelled')
    assert.deepEqual(JSON.parse(read(api)), originals(api))
  })
}

for (const [label, replace] of [
  ['edited', path => writeFileSync(path, '試験用\n')],
  ['same bytes, different file', path => {
    const text = readFileSync(path)
    renameSync(path, path + '.old')
    writeFileSync(path, text)
  }],
  ['symlink', path => { unlinkSync(path); symlinkSync('end.txt', path) }],
  ['hard link', path => linkSync(path, path + '.other')],
  ['removed', path => unlinkSync(path)],
]) {
  test(`one ${label} input prevents all three changes`, async t => {
    const api = await fixture(t), review = preview(api), prior = read(api)
    replace(join(api.root, 'body.txt'))
    await assert.rejects(commit(api, review))
    assert.equal(api.state, 'blocked')
    assert.equal(read(api), prior)
    assert.equal(await api.close(), 'unconfirmed')
  })
}

test('an input changed before the first confirmation never gets a preview', async t => {
  const api = await fixture(t)
  writeFileSync(join(api.root, 'end.txt'), '')
  assert.throws(() => preview(api), /stale/)
  assert.equal(api.state, 'blocked')
})

test('a linked trial destination is not followed or removed', async t => {
  const api = await fixture(t), review = preview(api), before = originals(api)
  const path = join(api.root, 'trial.json')
  unlinkSync(path)
  symlinkSync('intro.txt', path)
  await assert.rejects(commit(api, review), /stale/)
  assert.deepEqual(originals(api), before)
  assert.equal(await api.close(), 'unconfirmed')
})

test('DSH replaceIfVersion itself rejects a write after preflight and before dispatch', async t => {
  const api = await fixture(t), review = preview(api)
  const write = Fs.prototype.writeText
  let seen
  t.mock.method(Fs.prototype, 'writeText', async function (target, body, guard, signal) {
    assert.equal(guard.kind, 'replaceIfVersion')
    await write.call(this, target, '{}', guard, signal)
    try { return await write.call(this, target, body, guard, signal) }
    catch (error) { seen = error.code; throw error }
  })
  await assert.rejects(commit(api, review), /stale/)
  assert.equal(seen, 'FS_STALE_VERSION')
  assert.equal(read(api), '{}')
  assert.equal(await api.close(), 'unconfirmed')
  assert.equal(read(api), '{}')
})

test('two concurrent confirmations produce exactly one terminal write', async t => {
  const api = await fixture(t), review = preview(api)
  const writes = t.mock.method(Fs.prototype, 'writeText')
  const results = await Promise.allSettled([commit(api, review), commit(api, review)])
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected'])
  await assert.rejects(commit(api, review), /not-in-review/)
  assert.equal(writes.mock.callCount(), 1)
})

test('post-publication cancellation reports uncertainty, not a retry or a false rollback', async t => {
  const api = await fixture(t), review = preview(api)
  const write = Fs.prototype.writeText
  t.mock.method(Fs.prototype, 'writeText', async function (...args) {
    const result = await write.apply(this, args)
    api.cancel()
    return result
  })
  await assert.rejects(commit(api, review), /unconfirmed/)
  assert.equal(api.state, 'unconfirmed')
  assert.notDeepEqual(JSON.parse(read(api)), originals(api))
  await assert.rejects(commit(api, review), /not-in-review/)
  assert.equal(await api.close(), 'removed')
})

async function transcript(reply) {
  const input = new PassThrough(), output = new PassThrough()
  let text = ''
  output.on('data', chunk => {
    text += chunk
    const expected = String(chunk).match(/「((?:preview|copy) [a-f0-9]{64})」/)?.[1]
    if (expected) setImmediate(() => reply(input, expected))
  })
  const code = await run(names, input, output)
  input.destroy()
  output.destroy()
  return { code, text }
}

test('CLI requires both full phrases and prints the three exact line changes before writing', async () => {
  const { code, text } = await transcript((input, phrase) => input.write(phrase + '\n'))
  assert.equal(code, 0)
  for (const file of names) assert.ok(text.includes('--- ' + file))
  assert.match(text, /preview [a-f0-9]{64}[\s\S]*-本文: 例文\n\+本文: 例文を確認[\s\S]*copy [a-f0-9]{64}[\s\S]*試験コピー更新済み/)
  assert.match(text, /削除を確認/)
})

test('CLI refuses EOF and a wrong second answer without echoing its contents', async () => {
  for (const respond of [input => input.end(), (input, phrase) => input.write(
    (phrase.startsWith('copy ') ? 'invalid-input-not-to-be-printed' : phrase) + '\n')]) {
    const { code, text } = await transcript(respond)
    assert.equal(code, 1)
    assert.doesNotMatch(text, /試験コピー更新済み|invalid-input-not-to-be-printed/)
    assert.match(text, /取消[\s\S]*削除を確認/)
  }
})

test('lost response after a real write cannot authorize an implicit replay or deletion', async t => {
  const api = await fixture(t), review = preview(api)
  const write = Fs.prototype.writeText
  const calls = t.mock.method(Fs.prototype, 'writeText', async function (...args) {
    await write.apply(this, args)
    throw Error('lost acknowledgement')
  })
  await assert.rejects(commit(api, review), /unconfirmed/)
  assert.equal(api.state, 'unconfirmed')
  await assert.rejects(commit(api, review), /not-in-review/)
  assert.equal(calls.mock.callCount(), 1)
  assert.equal(await api.close(), 'unconfirmed')
  assert.equal(JSON.parse(read(api))['body.txt'], review.changes[1].after)
})

test('source drift while awaiting a write acknowledgement suppresses the success receipt', async t => {
  const api = await fixture(t), review = preview(api)
  const write = Fs.prototype.writeText
  t.mock.method(Fs.prototype, 'writeText', async function (...args) {
    const result = await write.apply(this, args)
    writeFileSync(join(api.root, 'intro.txt'), '変更\n')
    return result
  })
  await assert.rejects(commit(api, review), /unconfirmed/)
  assert.equal(await api.close(), 'unconfirmed')
  assert.equal(read(api, 'intro.txt'), '変更\n')
})
