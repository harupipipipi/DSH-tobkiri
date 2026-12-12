// Run separately against an already-installed official release. No npm or network.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

assert.ok(process.env.DSH_RUNTIME, 'DSH_RUNTIME must point to a test npm prefix with @deepseek-ai/dsh@0.3.0-rc.1')
const prefix = resolve(process.env.DSH_RUNTIME, 'node_modules/@deepseek-ai/dsh')
const manifest = JSON.parse(readFileSync(join(prefix, 'package.json')))
assert.equal(manifest.name, '@deepseek-ai/dsh')
assert.equal(manifest.version, '0.3.0-rc.1')
assert.equal(manifest.bin.dsh, 'lib/bin.js')
const launcher = join(prefix, manifest.bin.dsh)
const profile = 'tobkiri-scaffold'
const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'dsh scaffold # ')))
const exec = promisify(execFile)

function prepare(label) {
  const home = join(cwd, label)
  mkdirSync(join(home, 'profiles'), { recursive: true })
  cpSync(new URL('../profile', import.meta.url), join(home, 'profiles', profile), { recursive: true, force: false, errorOnExist: true })
  return home
}
async function run(home, args, expected = 0) {
  const cli = ['--import', new URL('offline.mjs', import.meta.url).href, launcher, ...args]
  const env = { HOME: home, USERPROFILE: home, DSH_HOME: home, DSH_TELEMETRY_DISABLED: 'true', PATH: process.env.PATH }
  const result = await exec(process.execPath, cli, { cwd, env, timeout: 30000, killSignal: 'SIGKILL' })
    .then(log => ({ ...log, code: 0 }), error => error)
  if (expected !== null) assert.equal(result.code, expected, String(result.stderr))
  return result
}
const generate = (id, out = 'demo') => ['--profile', profile, 'create', '--name', id, '--out', out]
const read = path => readFileSync(join(cwd, path), 'utf8')

try {
  const home = prepare('home')
  const help = await run(home, ['--profile', profile, '--help'])
  assert.match(help.stdout, /create --name/)
  mkdirSync(join(cwd, 'demo'))
  await run(home, generate('bad/name'), 2)
  await run(home, [...generate('sample'), '--force'], 2)
  assert.deepEqual(readdirSync(join(cwd, 'demo')), [])
  const created = await run(home, generate('my-plugin'))
  assert.match(created.stdout, /Not loaded or installed/)
  assert.doesNotMatch(created.stdout + created.stderr, /plugin loaded!/)
  const original = read('demo/index.js')
  assert.deepEqual(readdirSync(join(cwd, 'demo')).sort(), ['cordis.yml', 'index.js', 'package.json'])
  assert.equal(JSON.parse(read('demo/package.json')).name, 'my-plugin')
  await run(home, generate('other'), 1)
  assert.equal(read('demo/index.js'), original)
  console.log('PASS: official CLI help, rejected flags, create only, no overwrite')

  mkdirSync(join(cwd, 'race'))
  const contenders = await Promise.all([run(home, generate('first', 'race'), null),
    run(prepare('other-home'), generate('second', 'race'), null)])
  assert.deepEqual(contenders.map(item => item.code).sort(), [0, 1])
  const winner = contenders[0].code === 0 ? 'first' : 'second'
  assert.equal(JSON.parse(read('race/package.json')).name, winner)
  assert.ok(read('race/index.js').includes("export const name = '" + winner + "'"))
  assert.equal(JSON.parse(read('race/cordis.yml'))[0].insert[0].id, 'local-' + winner)
  console.log('PASS: two independent CLI processes, one coherent project')

  // The simpler offline development check in the README needs no server.
  const preview = join(home, 'profiles', 'preview')
  mkdirSync(preview)
  writeFileSync(join(preview, 'package.json'), JSON.stringify({
    name: 'dsh-profile-preview', private: true, dependencies: {}, dsh: { profile: { bundles: [] } },
  }), { flag: 'wx' })
  const check = await run(home, ['--profile', 'preview', '--patch', './demo/cordis.yml'])
  assert.equal(check.stdout.trim(), '[my-plugin] plugin loaded!')
  console.log('PASS: explicit offline --patch in an empty profile')

  // A separate Web boot loads the approved fixture, without server,
  // credential adapters or remote services. Exit after the Loader commits.
  const quiet = [
    'hmr', 'session-title-llm', 'web-startup', 'webserver', 'web-runtime', 'connection',
    'authentication-token', 'open-in-app', 'directory-picker', 'harness-dev-context', 'remote-connection',
    'llm-deepseek', 'llm-deepseek-account', 'llm-pi-ai', 'session-log-download', 'session-controller',
    'file-upload', 'device-hub', 'ui-deliverables', 'deepseek-chat-import',
  ].map(id => ({ id, disabled: true }))
  quiet.push({ insert: [{ id: 'end-fixture', name: fileURLToPath(new URL('ready.mjs', import.meta.url)) }] })
  writeFileSync(join(cwd, 'offline.yml'), JSON.stringify(quiet), { flag: 'wx' })
  const web = await run(home, ['web', '--patch', './offline.yml', '--patch', './demo/cordis.yml'])
  assert.equal(web.stdout.match(/\[my-plugin\] plugin loaded!/g)?.length, 1)
  assert.match(web.stdout, /Web fixture ready/)
  assert.doesNotMatch(web.stderr, /did not activate/)
  console.log('PASS: separate dsh web --patch, exactly one plugin loaded, Web ready, clean exit')
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
