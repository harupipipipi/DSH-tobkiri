import test from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync } from 'fflate'
import { offer, ZipProblem } from '../src/zip.js'

const root = '/fixture', session = 'only-this-session'
const signal = new AbortController().signal
const cards = names => names.map((path, index) => ({ seq: 4, index, path }))
const ok = value => ({ ok: true, value })
const missing = code => ({ ok: false, error: { code, message: '/private/never-display' } })
const bytes = (...data) => Uint8Array.of(...data)
const MiB = 1024 * 1024
function fixture(items) {
  const calls = []
  const meta = path => ({ absolutePath: path, bytes: items[path]?.length, version: 'current' })
  const files = {
    async stat(id, path, abort) {
      abort.throwIfAborted()
      calls.push(['stat', id, path])
      return ok(meta(path))
    },
    async readBytes(id, path, options, abort) {
      abort.throwIfAborted()
      calls.push(['read', id, path, options])
      return ok({ ...meta(path), data: items[path], offset: 0, eof: true })
    },
  }
  return { calls, files, menu: offer(cards(Object.keys(items)), root, session, files) }
}

test('closed allowlist: no stat until selection; only selected files; exact bytes and flat relative names', async () => {
  const data = { '/fixture/A/資料.txt': bytes(0, 255, 43), '/fixture/B/table.csv': bytes(55),
    '/fixture/C/資料.txt': bytes(8, 0), '/fixture/D/empty': bytes() }
  const { calls, menu } = fixture(data)
  assert.deepEqual(calls, [])
  assert(!JSON.stringify(menu.choices).includes(root))
  for (const bad of [[], [3, 3], ['1'], [0], [99], ['/fixture/B/table.csv'], '1']) {
    await assert.rejects(menu.inspect(bad, signal), ZipProblem)
  }
  assert.deepEqual(calls, [])
  const plan = await menu.inspect([4, 1, 3], signal)
  assert.equal(plan.total, 5)
  assert.equal(calls.length, 3)
  assert(calls.every(([method]) => method === 'stat'))
  const names = ['資料.txt', '資料 (2).txt', 'empty']
  assert.deepEqual(plan.entries.map(e => e.output), names)
  assert(!JSON.stringify(plan).includes(root))
  const blob = await plan.build(signal)
  assert.equal(blob.type, 'application/zip')
  const raw = Buffer.from(await blob.arrayBuffer())
  assert(!raw.includes(root) && !raw.includes('table.csv'))
  const expanded = unzipSync(Uint8Array.from(raw))
  assert.deepEqual(Object.keys(expanded), names)
  const selected = Object.keys(data).filter(p => !p.includes('/B/'))
  assert.deepEqual(calls.filter(c => c[0] === 'read'), selected.map(p => ['read', session, p, {}]))
  assert(calls.every(([, id, path]) => id === session && selected.includes(path)))
  names.forEach((name, i) => assert.deepEqual(expanded[name], data[selected[i]]))
})

test('duplicate declarations keep one card; case/Unicode collisions have visible unique outputs', async () => {
  const paths = ['a/one.md', 'b/ONE (2).md', 'b/ONE.MD', 'a/é', 'b/e\u0301', 'a/one.md']
  const files = { stat: async (_, p) => ok({ absolutePath: root + '/' + p, version: 'v', bytes: 1 }) }
  const menu = offer(cards(paths), root, session, files)
  assert.equal(menu.choices.length, 5)
  const plan = await menu.inspect([1, 2, 3, 4, 5], signal)
  assert.deepEqual(plan.entries.map(e => e.output), ['one.md', 'ONE (2).md', 'ONE (3).MD', 'é', 'e\u0301 (2)'])
})

test('outside, traversal, hidden, likely secret, ambiguous and archive names never reach the Host', async () => {
  const excluded = ['/other/a', '/fixture-prefix/test', '../a', '/fixture/../x', 'a//x', '~user/foo',
    'C:\\other\\p', 'file:///a', '\\\\server\\share', 'dir\\name', 'CON.txt', 'dir/a\u202Etxt',
    'a\u0000', 'b.. ', 'a／b.txt', 'x:y', 'notes/.env.local', '.ssh/key.pub', 'keys/client.pem',
    'credentials.json', 'secret.txt', 'api_key.txt', 'accessToken.json', 'id_ed25519', 'archive.ZIP',
    'logs.tar.gz', 'raw/backup.7z', 'key.p12', 'A'.repeat(181)]
  let touched = 0
  const files = { stat() { touched++ } }
  const menu = offer(cards(excluded), root, session, files)
  for (const item of menu.choices) {
    assert(item.reason && !item.name, 'expected blocked row ' + item.number)
    await assert.rejects(menu.inspect([item.number], signal), ZipProblem)
  }
  assert.equal(touched, 0)
  for (const cwd of ['/', '', undefined, 'C:\\', '\\\\share\\root', '/tmp/../tmp']) {
    assert(offer(cards(['ok.txt']), cwd, session, files).choices[0].reason)
  }
  assert.throws(() => offer([{ path: 'missing-index' }], root, session, files), ZipProblem)
})

test('Windows drive root and separators: one safe leaf, exact canonical target only', async () => {
  const path = 'D:\\project\\sub\\草案.txt'
  const files = { stat: async () => ok({ absolutePath: path, version: '1', bytes: 3 }) }
  const menu = offer(cards([path, 'C:\\other\\name', '\\\\server\\file', 'D:\\project\\..\\file']), 'D:\\project', session, files)
  assert.deepEqual(menu.choices.map(r => !r.reason), [true, false, false, false])
  assert.equal((await menu.inspect([1], signal)).entries[0].output, '草案.txt')
})

test('missing, unreadable, final symlink/directory, resolved parent redirect and unknown size fail before bytes', async () => {
  for (const [result, expected] of [
    [missing('workspace-file/not-found'), /見つかりません/],
    [missing('workspace-file/not-regular-file'), /通常のファイル/],
    [missing('workspace-file/too-large'), /ホストの読取上限/],
    [missing('unavailable'), /読み取れません/],
    [ok({ absolutePath: '/elsewhere/f', bytes: 1, version: 'v' }), /場所/],
    [ok({ absolutePath: '/fixture/f', version: 'v' }), /サイズ/],
    [ok({ absolutePath: '/fixture/f', bytes: 1 }), /サイズ/],
  ]) {
    const { menu, files, calls } = fixture({ '/fixture/f': bytes(1) })
    files.stat = async () => result
    await assert.rejects(menu.inspect([1], signal), expected)
    assert.deepEqual(calls, [])
  }
})

test('metadata caps: 16 files, 8 MiB each, 24 MiB total, no partial reads', async () => {
  const names = Array.from({ length: 17 }, (_, i) => '/fixture/f' + i)
  const { calls, menu, files } = fixture(Object.fromEntries(names.map(n => [n, bytes(1)])))
  const all = names.map((_, i) => i + 1)
  await assert.rejects(menu.inspect(all, signal), /16件/)
  assert.equal(calls.length, 0)
  assert.equal((await menu.inspect(all.slice(1), signal)).entries.length, 16)
  let size = 8 * MiB
  files.stat = async (_, absolutePath) => ok({ absolutePath, version: 'same', bytes: size })
  assert.equal((await menu.inspect([1, 2, 3], signal)).total, 24 * MiB)
  await assert.rejects(menu.inspect([1, 2, 3, 4], signal), /合計/)
  size++
  await assert.rejects(menu.inspect([1], signal), /1件/)
  assert(!calls.some(c => c[0] === 'read'))
  assert.throws(() => offer(cards(Array(129).fill('a')), root, session, files), /128/)
})

test('change after review, bad content metadata or partial response cannot produce a ZIP', async () => {
  for (const change of [{ bytes: 5 }, { version: 'new' }, { absolutePath: '/foreign/a' },
    { eof: false }, { offset: 1 }, { data: bytes() }, { data: ['x'] }]) {
    const { menu, files } = fixture({ '/fixture/a': bytes(1, 2, 3) })
    const plan = await menu.inspect([1], signal)
    const read = files.readBytes
    files.readBytes = async (...args) => ok({ ...(await read(...args)).value, ...change })
    await assert.rejects(plan.build(signal), ZipProblem)
  }
  const { menu, files, calls } = fixture({ '/fixture/b': bytes(9) })
  const plan = await menu.inspect([1], signal)
  files.stat = async () => ok({ absolutePath: '/fixture/b', bytes: 1, version: 'changed' })
  await assert.rejects(plan.build(signal), /変更/)
  assert(!calls.some(c => c[0] === 'read'))
})

test('failure midway: no skipped entries, no provider details in errors, no further files', async () => {
  const { menu, files } = fixture({ '/fixture/a': bytes(1), '/fixture/b': bytes(2), '/fixture/c': bytes(3) })
  const plan = await menu.inspect([1, 2, 3], signal)
  const read = files.readBytes
  let reads = 0
  files.readBytes = async (...args) => {
    if (++reads === 2) throw Error('/private/never-display')
    return read(...args)
  }
  await assert.rejects(plan.build(signal), e => e instanceof ZipProblem &&
    e.message.startsWith('提示 2') && !e.message.includes('private'))
  assert.equal(reads, 2)
})

test('abort before stat or in flight discards even a late successful response', async () => {
  const { menu, calls, files } = fixture({ '/fixture/a': bytes(1), '/fixture/b': bytes(2) })
  await assert.rejects(menu.inspect([1], AbortSignal.abort()), { name: 'AbortError' })
  assert.deepEqual(calls, [])
  const controller = new AbortController()
  const plan = await menu.inspect([1, 2], signal)
  const read = files.readBytes
  files.readBytes = async (...args) => {
    const result = await read(...args)
    controller.abort()
    return result
  }
  await assert.rejects(plan.build(controller.signal), { name: 'AbortError' })
  assert.equal(calls.filter(c => c[0] === 'read').length, 1)
})
