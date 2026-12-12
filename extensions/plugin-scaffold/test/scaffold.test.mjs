import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply, main } from '../profile/scaffold.mjs'

function fixture(t) {
  const cwd = process.cwd()
  const dir = fs.mkdtempSync(join(tmpdir(), 'dsh scaffold # '))
  process.chdir(dir)
  const root = process.cwd()
  fs.mkdirSync('out')
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  t.after(() => {
    process.chdir(cwd)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return root
}

const args = (id = 'my-plugin', out = 'out') => ['create', '--name', id, '--out', out]
const read = dir => Object.fromEntries(fs.readdirSync(dir).sort().map(file => [file, fs.readFileSync(join(dir, file), 'utf8')]))

test('one local package, no scripts, and an absolute overlay quoted as data; byte-stable repeat', t => {
  const cwd = fixture(t)
  assert.equal(main(args()), 0)
  assert.equal(process.cwd(), cwd)
  const files = read('out')
  assert.deepEqual(Object.keys(files), ['cordis.yml', 'index.js', 'package.json'])
  assert.deepEqual(JSON.parse(files['package.json']), {
    name: 'my-plugin', version: '0.0.0', private: true, type: 'module', exports: './index.js',
  })
  assert.deepEqual(JSON.parse(files['cordis.yml']), [
    { insert: [{ id: 'local-my-plugin', name: join(cwd, 'out', 'index.js') }] },
  ])
  assert.match(files['index.js'], /export function apply\(ctx\)/)
  assert.equal(main(args('another-plugin')), 1)
  assert.deepEqual(read('out'), files)
  fs.renameSync('out', 'previous')
  fs.mkdirSync('out')
  assert.equal(main(args()), 0)
  assert.deepEqual(read('out'), files)
})

test('argument errors and help leave the destination alone', t => {
  const cwd = fixture(t)
  assert.equal(main(['--help']), 0)
  for (const invalid of ['', 'a'.repeat(64), 'MyPlugin', 'a/', '-', '-a', 'x--x', 'x-', '.', '..', './out',
    '../out', 'x/out', 'x\\out', 'con', 'nul', 'com1', 'lpt8', 'node_modules', "x'y", 'x:y', 'a\n',
    'x\u0000', ' a', '@scope/name', join(cwd, 'out')]) {
    assert.equal(main(args(invalid)), 2)
    assert.equal(main(args('demo', invalid)), 2)
  }
  for (const invalid of ['fs', 'console', 'path', 'dsh', 'tobkiri-scaffold']) assert.equal(main(args(invalid)), 2)
  for (const invalid of [[], ['create'], ['--help', ...args()], [...args(), '--force'],
    [...args(), '--out', 'out'], ['create', '--name', 'demo', '--name', 'out']]) {
    assert.equal(main(invalid), 2)
  }
  assert.deepEqual(read('out'), {})
})

test('missing, non-directory, dotted and unrelated entries are never created or overwritten', t => {
  fixture(t)
  assert.equal(main(args('demo', 'missing')), 1)
  assert(!fs.existsSync('missing'))
  fs.writeFileSync('regular', 'untouched')
  assert.equal(main(args('demo', 'regular')), 1)
  assert.equal(fs.readFileSync('regular', 'utf8'), 'untouched')
  for (const file of ['package.json', 'index.js', 'cordis.yml', '.keep', 'unrelated']) {
    fs.writeFileSync(join('out', file), 'keep')
    assert.equal(main(args()), 1)
    assert.deepEqual(read('out'), { [file]: 'keep' })
    fs.unlinkSync(join('out', file))
  }
})

test('refuse a linked directory and a dangling entry', t => {
  const root = fixture(t)
  fs.symlinkSync(join(root, 'out'), 'alias', 'junction')
  assert.equal(main(args('demo', 'alias')), 1)
  assert.deepEqual(read('out'), {})
  fs.symlinkSync(join(root, 'absent'), 'out/index.js', 'junction')
  assert.equal(main(args()), 1)
  assert(fs.lstatSync('out/index.js').isSymbolicLink())
  assert(!fs.existsSync('absent'))
})

test('an output directory replaced just before entry cannot redirect writes', t => {
  const root = fixture(t)
  fs.mkdirSync('other')
  const chdir = process.chdir
  t.mock.method(process, 'chdir', path => {
    fs.renameSync('out', 'moved')
    fs.symlinkSync(join(root, 'other'), 'out', 'junction')
    chdir.call(process, path)
  }, { times: 1 })
  assert.equal(main(args()), 1)
  assert.equal(process.cwd(), root)
  assert.deepEqual(read('moved'), {})
  assert.deepEqual(read('other'), {})
})

test('race after the empty check: never overwrite or unlink a competing file', t => {
  const root = fixture(t)
  const open = fs.openSync
  t.mock.method(fs, 'openSync', (path, flags, mode) => {
    if (path === 'index.js' && flags === 'wx') fs.writeFileSync('index.js', 'someone else')
    return open(path, flags, mode)
  })
  syncBuiltinESMExports()
  try {
    assert.equal(main(args()), 1)
    assert.equal(process.cwd(), root)
    assert.deepEqual(read('out'), { 'package.json': '', 'index.js': 'someone else' })
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})

test('do not generate during plugin application or under a different composition', t => {
  fixture(t)
  const base = { name: 'tobkiri-scaffold', startedBundles: [], overlayPaths: [] }
  for (const change of [{ name: 'web' }, { startedBundles: ['base'] }, { overlayPaths: ['extra'] }]) {
    assert.throws(() => apply({ profileContext: { ...base, ...change } }), /dedicated/)
  }
  let ready, exit
  apply({ profileContext: base, effect: fn => fn(), cmdlineArgs: { get: () => args() },
    appReady: { onReady(fn) { ready = fn } }, appExit: code => { exit = code } })
  assert.deepEqual(read('out'), {})
  assert.equal(exit, undefined)
  ready()
  assert.equal(exit, 0)
  assert.equal(fs.readdirSync('out').length, 3)
})
