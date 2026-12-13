import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { diagnose } from '../lib/report.mjs'

test('non-Linux hosts do not inspect executable candidates or packages', () => {
  for (const platform of ['darwin', 'win32', 'unknown']) {
    const result = diagnose(platform, undefined, assert.fail)
    assert.equal(result.host, 'unsupported-host')
    assert.equal(result.linuxSeat, 'not-established')
    assert.equal(result.bundle, 'unverified')
  }
})

test('only two fixed candidates; even both present is not evidence of a seat, authority or cleanup', () => {
  const paths = []
  const report = diagnose('linux', undefined, path => { paths.push(path); return 'candidate-file-only' })
  assert.deepEqual(paths, ['/usr/bin/Xvfb', '/usr/bin/weston'])
  assert.equal(report.linuxSeat, 'not-established')
  assert.equal(report.exclusiveSeat, 'unverified')
  assert.equal(report.stopAndRevoke, 'no-owned-linux-seat-to-test')
  assert.deepEqual(report.packageChecks.access, ['not-specified', 'not-specified'])
})

test('a different bundle or linked package is not recognized and private strings are not returned', () => {
  const temp = mkdtempSync(join(tmpdir(), 'synthetic-seat-'))
  try {
    const root = join(temp, 'node_modules')
    const folder = join(root, '@deepseek-ai')
    const bundle = join(folder, 'dsh-cua-bundle')
    mkdirSync(bundle, { recursive: true })
    writeFileSync(join(bundle, 'package.json'), '{"private":"not-a-receipt"}')
    symlinkSync(bundle, join(folder, 'dsh-cua'), 'dir')
    const r = diagnose('linux', root, () => 'absent-at-fixed-path')
    assert.deepEqual(r.packageChecks.bundle, ['different', 'missing'])
    assert.deepEqual(r.packageChecks.access, ['unverified', 'unverified'])
    assert.deepEqual(r.packageChecks.registry, ['missing', 'missing'])
    assert.equal(r.bundle, 'unverified')
    assert.doesNotMatch(JSON.stringify(r), /not-a-receipt|synthetic-seat|private/)
  } finally { rmSync(temp, { force: true, recursive: true }) }
})

test('CLI requires exact flags and the static check never runs the SDL fixture or reports readiness', () => {
  const run = (...args) => spawnSync(process.execPath, ['check.mjs', ...args], { env: {}, encoding: 'utf8' })
  for (const args of [[], ['--fixture=sdl-dummy'], ['--check', '--fixture=other'], ['--check', '--extra']]) {
    const result = run(...args)
    assert.equal(result.status, 64)
    assert.equal(result.stdout, '')
  }
  const status = run('--check')
  assert.equal(status.status, 2)
  const record = JSON.parse(status.stdout)
  assert.equal(record.linuxSeat, 'not-established')
  assert.equal('inProcessOnly' in record, false)
})
