import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { encode, format, lock, manifestFor, publisher, runtime, selection, snapshot, version } from '../profile.mjs'

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url))
const installed = process.env.DSH_TEST_RUNTIME
const web = [runtime + '-base', runtime + '-web-app']
const marker = 'SYNTHETIC_PRIVATE_VALUE'
function fixture(t) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'profile-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const options = { cwd: dir, env: { HOME: dir, DSH_HOME: dir }, timeout: 30000 }
  const profile = join(dir, 'source')
  const out = join(dir, 'portable.json')
  const target = join(dir, 'profiles', 'new-web')
  mkdirSync(profile)
  mkdirSync(join(dir, 'profiles'))
  const set = value => writeFileSync(join(profile, 'package.json'), encode(value))
  set(manifestFor(web))

  function run(...args) {
    const result = spawnSync(process.execPath, [cli, ...args], { ...options, input: '', encoding: 'utf8' })
    assert.ifError(result.error)
    assert.equal((result.stdout + result.stderr).includes(dir), false)
    assert.equal((result.stdout + result.stderr).includes(marker), false)
    return result
  }
  function approve(args, beforeAnswer = () => {}) {
    // Test only: interact solely with this fixture's new, disposable destination.
    assert.equal(args[0], 'import')
    assert.equal(args[3], target)
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [cli, ...args], options)
      let output = '', errors = '', answered = false
      child.stderr.on('data', chunk => { errors += chunk })
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', chunk => {
        output += chunk
        const code = output.match(/import [a-f0-9]{16}/)?.[0]
        if (answered || !code) return
        answered = true
        try { beforeAnswer(); child.stdin.end(code + '\n') }
        catch (error) { child.kill(); reject(error) }
      })
      child.on('error', reject)
      child.on('close', status => resolve({ status, output, errors, answered }))
    })
  }
  return { dir, profile, out, target, set, run, approve }
}

test('only the shipped tuples survive; no fields or user overlays are interpreted', t => {
  const { profile, set } = fixture(t)
  const data = manifestFor(web)
  data.name = marker
  data.dsh.profile.config = { local: '../temporary', approvals: [marker] }
  data.scripts = { preinstall: marker }
  set(data)
  // A directory instead of a file would make any attempt to read this layer fail.
  mkdirSync(join(profile, 'cordis.patch.yml'))
  assert.deepEqual(selection(profile), web)
  assert.deepEqual(manifestFor(selection(profile)), { private: true, dependencies: {}, dsh: { profile: { bundles: web } } })
  for (const bundles of [null, [], web.slice().reverse(), [...web, web[1]], [marker], ['../custom'], ['/foreign']]) {
    set({ dsh: { profile: { bundles } } })
    assert.throws(() => selection(profile), /未対応/)
  }
  set({ ...manifestFor(web), dependencies: { [marker]: 'file:../local' } })
  assert.throws(() => selection(profile), /追加依存/)
})

test('bad or missing runtime and unrecognized profiles do not produce a file or leak input', t => {
  const { dir, profile, out, run, set } = fixture(t)
  const fake = join(dir, 'fake')
  mkdirSync(join(fake, 'node_modules', publisher), { recursive: true })
  const missing = run('export', fake, profile, out)
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /パッケージがない/)
  set({ dsh: { profile: { bundles: [marker] } } })
  assert.equal(run('export', join(dir, 'absent'), profile, out).status, 1)
  assert.equal(existsSync(out), false)
})

test('unknown format, publisher, version, ID or hash rejected before touching the target', t => {
  const { dir, out, run, target } = fixture(t)
  const input = { format, version, publisher, runtime, bundles: web, packages: [{ id: runtime, sha256: '0'.repeat(64) }] }
  for (const [change, reason] of [
    [{ format: 'future' }, /形式/], [{ version: 'latest' }, /版/], [{ publisher: marker }, /発行元/],
    [{ packages: [{ id: marker }] }, /未知/], [{ packages: [] }, /依存/], [{}, /ハッシュ/],
  ]) {
    writeFileSync(out, encode({ ...input, ...change }))
    const result = run('import', join(dir, 'absent'), out, target)
    assert.equal(result.status, 1)
    assert.match(result.stderr, reason)
    assert.equal(existsSync(target), false)
  }
})

test('existing target, alias, non-JSON input and oversized input fail without mutation', t => {
  const { dir, profile, out, run, target } = fixture(t)
  const saved = readFileSync(join(profile, 'package.json'))
  writeFileSync(out, marker)
  assert.equal(run('import', dir, out, profile).status, 1)
  assert.deepEqual(readFileSync(join(profile, 'package.json')), saved)
  assert.equal(run('preview', join(dir, 'absent'), out, target).status, 1)
  writeFileSync(out, marker.repeat(7200))
  assert.equal(run('preview', join(dir, 'absent'), out, target).status, 1)
  const alias = join(dir, 'alias')
  symlinkSync(profile, alias, 'junction')
  assert.throws(() => selection(alias))
  assert.equal(existsSync(target), false)
})

test('every supported stack matches the official release definitions', { skip: !installed }, async () => {
  const from = createRequire(join(installed, 'node_modules', runtime, 'package.json'))
  const catalog = await import(pathToFileURL(from.resolve('@deepseek-ai/dsh-official-bundles')))
  for (const ids of [catalog.DEFAULT_PROFILE_BUNDLES, ...Object.values(catalog.PROFILE_TEMPLATES).map(p => p.bundles)]) {
    const actual = snapshot(installed, ids)
    assert.deepEqual(actual.bundles, ids)
    const packages = new Set(actual.packages.map(item => item.id))
    for (const id of ids) {
      const dir = join(installed, 'node_modules', id)
      const patch = JSON.parse(readFileSync(join(dir, 'package.json'))).dsh.bundle.patch
      for (const file of [patch].flat()) {
        const text = readFileSync(join(dir, file), 'utf8')
        for (const [ref] of text.matchAll(/@deepseek-ai\/dsh[\w-]+/g)) assert.ok(packages.has(ref))
      }
    }
  }
})

test('clean local copy: preview, cancellation, approval, official profile loader and later drift', { skip: !installed }, async t => {
  const { dir, profile, out, target, set, run, approve } = fixture(t)
  const from = createRequire(join(installed, 'node_modules', runtime, 'package.json'))
  const boot = await import(pathToFileURL(from.resolve('@deepseek-ai/dsh-app-boot')))
  const baseline = join(dir, 'existing')
  boot.initProfile(baseline, [runtime + '-base', runtime + '-headless'])
  const before = readFileSync(join(baseline, 'package.json'))
  const secret = { name: marker, history: marker, key: marker, path: dir, signingKey: marker, approved: true, log: marker }
  set({ ...manifestFor(web), ...secret, dsh: { profile: { bundles: web, config: secret } } })
  for (const file of ['cordis.patch.yml', '.credentials.yaml', 'history.json', 'approval.log'])
    writeFileSync(join(profile, file), encode(secret))
  assert.equal(run('export', installed, profile, out).status, 0)
  const original = readFileSync(out, 'utf8')
  assert.equal(original.includes(marker), false)
  assert.equal(original.includes(dir), false)
  const data = JSON.parse(original)
  assert.deepEqual(data, snapshot(installed, web))
  assert.deepEqual(Object.keys(data), ['format', 'publisher', 'version', 'runtime', 'bundles', 'packages'])
  const clean = join(dir, 'clean')
  for (const item of data.packages) {
    assert.deepEqual(Object.keys(item), ['id', 'sha256'])
    cpSync(join(installed, 'node_modules', item.id), join(clean, 'node_modules', item.id), { recursive: true })
  }
  const args = [clean, out, target, baseline]
  const preview = run('preview', ...args)
  assert.equal(preview.status, 0)
  assert.match(preview.stdout, /追加: @deepseek-ai\/dsh-web-app/)
  assert.match(preview.stdout, /新規側に含めない項目: @deepseek-ai\/dsh-headless/)
  assert.match(run('import', ...args).stdout, /取り消しました/)
  assert.equal(existsSync(target), false)
  for (const tamper of [
    encode({ ...data, extra: secret }), encode({ ...data, packages: data.packages.slice(1) }),
    original.replace('{', '{"format":"future",'),
  ]) {
    writeFileSync(out, tamper)
    assert.equal(run('import', ...args).status, 1)
    assert.equal(existsSync(target), false)
  }
  writeFileSync(out, original)
  const changed = await approve(['import', ...args], () => writeFileSync(out, encode({ ...data, version: 'unrecognized' })))
  assert.equal(changed.answered, true)
  assert.equal(changed.status, 1)
  assert.equal(existsSync(target), false)
  writeFileSync(out, original)
  const patch = join('node_modules', web[1], 'cordis.patch.yml')
  const drift = await approve(['import', ...args], () => writeFileSync(join(clean, patch), '[]\n'))
  assert.equal(drift.answered, true)
  assert.match(drift.errors, /ハッシュ不一致/)
  assert.equal(drift.status, 1)
  assert.equal(existsSync(target), false)
  copyFileSync(join(installed, patch), join(clean, patch))
  const result = await approve(['import', ...args])
  assert.equal(result.status, 0, result.errors)
  assert.deepEqual(readdirSync(target).sort(), ['package.json', lock])
  assert.equal(readFileSync(join(target, lock), 'utf8'), original)
  assert.deepEqual(JSON.parse(readFileSync(join(target, 'package.json'))), manifestFor(web))
  const loaded = boot.loadProfile('dsh', 'new-web', join(clean, 'node_modules', runtime, 'package.json'), dir)
  assert.deepEqual(loaded.skippedBundles, [])
  assert.deepEqual(loaded.layers.map(layer => layer.packageName), web)
  assert.ok(loaded.layers.every(layer => layer.packageDir.startsWith(clean) && layer.patches.length > 0))
  assert.equal(loaded.patches.length, 0)
  assert.equal(run('verify', clean, target).status, 0)
  assert.equal(run('import', ...args).status, 1)
  writeFileSync(join(target, 'package.json'), encode({ ...manifestFor(web), extra: marker }))
  assert.match(run('verify', clean, target).stderr, /マニフェストが変更/)
  writeFileSync(join(target, 'package.json'), encode(manifestFor(web)))
  writeFileSync(join(clean, patch), '[]\n')
  const mismatch = run('verify', clean, target)
  assert.equal(mismatch.status, 1)
  assert.match(mismatch.stderr, /ハッシュ不一致/)
  copyFileSync(join(installed, patch), join(clean, patch))
  const manifest = join(clean, 'node_modules', web[1], 'package.json')
  writeFileSync(manifest, encode({ ...JSON.parse(readFileSync(manifest)), version: '0.3.0' }))
  assert.match(run('verify', clean, target).stderr, /導入版/)
  assert.deepEqual(readFileSync(join(baseline, 'package.json')), before)
  assert.equal(readFileSync(join(target, lock), 'utf8'), original)
})
