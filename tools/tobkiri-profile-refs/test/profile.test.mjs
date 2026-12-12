import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, linkSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const invalid = () => 'synthetic-' + randomUUID(); // deliberately not a provider key
const ref = 'TOBKIRI_LOCAL_MODEL_KEY';
const guard = new URL('guard.mjs', import.meta.url).href;
const cli = fileURLToPath(new URL('../profile.mjs', import.meta.url));
const helper = fileURLToPath(new URL('./probe.mjs', import.meta.url));
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'tobkiri-refs-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const home = join(cwd, '.tobkiri-profile-host');
  const dir = alias => join(home, 'profiles', 'tobkiri-ref-' + alias);
  const file = alias => {
    const meta = JSON.parse(readFileSync(join(dir(alias), '.binding.json'), 'utf8'));
    return join(dir(alias), '.local-ref-' + meta.id + '.yaml');
  };
  let inherited;
  function run(command, args, { input = {}, ok = true, output, denyDocument = false } = {}) {
    const result = spawnSync(process.execPath, ['--import', guard, command, ...args], {
      cwd, env: { HOME: cwd, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', ...(inherited && { [ref]: inherited }),
        ...(denyDocument && { NO_PROFILE_DOCUMENT: '1' }) },
      timeout: 10000, input: JSON.stringify(input), encoding: 'utf8',
    });
    // Never let assertions interpolate stdout, stderr, argv, or document bytes.
    assert.equal(result.status, ok ? 0 : 1, 'unexpected child status');
    assert(result.stderr === (ok ? '' : '専用プロファイルを利用できません。\n'), 'unsafe diagnostic');
    assert(result.stdout === (ok ? output + '\n' : ''), 'unexpected CLI output');
  }
  const probe = (action, alias, input = {}, source = 'model') =>
    run(helper, [action, alias, source], { input, output: 'OK' });
  const create = () => run(cli, ['new-home'], { output: '専用ホームを新規作成しました。' });
  const authorize = (alias, source = 'model') => run(cli, ['authorize', alias, source],
    { output: '専用プロファイルと空の参照先を新規作成しました。' });
  const check = (alias, configured, source = 'model') => run(cli, ['check', alias, source],
    { output: JSON.stringify({ configured }) });
  const refuse = (...args) => run(cli, args, { ok: false });
  const rejectSource = () => run(cli, ['check', 'first', 'search'], { ok: false, denyDocument: true });
  create();
  authorize('first');
  return { cwd, home, dir, file, create, authorize, check, probe, refuse, rejectSource, inherit(value) { inherited = value; } };
}

test('new, named profile only; refuse replacement, path syntax and unauthorized sources', t => {
  const x = fixture(t);
  x.refuse('new-home');
  assert.equal(readFileSync(join(x.home, '.gitignore'), 'utf8'), '*\n');
  x.refuse('authorize', 'first', 'model');
  x.refuse('authorize', '../other', 'model');
  x.refuse('authorize', 'other', 'unrecognized');
  x.rejectSource();
  x.refuse('check', 'missing', 'model');
  x.check('first', false);
  assert.equal(statSync(x.file('first')).mode & 0o777, 0o600);
  assert(!existsSync(x.dir('other')));
  assert(!existsSync(join(x.home, '.credentials.yaml')));
});

test('two fresh profiles, same ref, distinct official values across restarts; neither value nor mask exported', t => {
  const x = fixture(t);
  const a = invalid(), b = invalid();
  x.authorize('second');
  x.probe('seed', 'first', { expected: a });
  x.check('second', false);
  x.probe('seed', 'second', { expected: b });
  const snapshots = ['first', 'second'].map(name => readFileSync(x.file(name)));
  for (const [name, expected] of [['first', a], ['second', b], ['first', a]]) {
    x.check(name, true);
    x.probe('consumer', name, { expected, decoy: invalid() });
    for (const basename of ['package.json', '.binding.json', 'cordis.patch.yml']) {
      const metadata = readFileSync(join(x.dir(name), basename));
      assert(!metadata.includes(a) && !metadata.includes(b));
    }
  }
  x.probe('consumer-error', 'first', { expected: a });
  assert(readFileSync(x.file('first')).equals(snapshots[0]));
  assert(readFileSync(x.file('second')).equals(snapshots[1]));
  assert(!existsSync(join(x.home, '.credentials.yaml')));
});

for (const layer of ['process', 'project-env', 'user-env', 'file']) {
  test('ordinary positive control vs empty file, absent service and lost file: ' + layer, t => {
    const x = fixture(t), expected = invalid();
    let marker;
    if (layer === 'process') x.inherit(expected);
    else {
      marker = layer === 'file' ? join(x.home, '.credentials.yaml')
        : join(layer === 'project-env' ? x.cwd : x.home, '.env');
      writeFileSync(marker, layer === 'file' ? 'version: 1\nrefs:\n  ' + ref + ': ' + expected + '\n'
        : ref + '=' + expected + '\n', { mode: 0o600 });
    }
    const before = marker && readFileSync(marker);
    x.probe('control', 'first', { expected, layer });
    x.probe('empty', 'first');
    x.probe('missing-service', 'first');
    x.probe('consumer', 'first', { expected: null });
    x.check('first', false);
    const path = x.file('first');
    renameSync(path, path + '.withheld');
    x.refuse('check', 'first', 'model');
    assert(!existsSync(path));
    if (marker) assert(readFileSync(marker).equals(before));
  });
}

test('lost during a turn: the cached value is not returned after the file disappears', t => {
  const x = fixture(t);
  x.authorize('second', 'search');
  x.probe('seed', 'second', { expected: invalid() }, 'search');
  x.check('second', true, 'search');
  x.probe('lost-during-use', 'second', {}, 'search');
  x.refuse('check', 'second', 'search');
});

test('owner-only modes, links and swapped binding headers are refused', t => {
  const x = fixture(t);
  x.authorize('second');
  const first = x.file('first'), second = x.file('second');
  const refuse = () => x.refuse('check', 'first', 'model');
  chmodSync(first, 0o644);
  refuse();
  assert.equal(statSync(first).mode & 0o777, 0o644);
  chmodSync(first, 0o600);
  chmodSync(x.dir('first'), 0o755);
  refuse();
  chmodSync(x.dir('first'), 0o700);
  renameSync(first, first + '.original');
  symlinkSync(second, first);
  refuse();
  renameSync(first, first + '.link');
  linkSync(second, first);
  refuse();
  rmSync(first);
  writeFileSync(first, readFileSync(second), { mode: 0o600 });
  refuse();
  const before = readFileSync(first);
  assert(before.equals(readFileSync(second)));
  x.check('second', false);
});

test('reject malformed encoding, foreign format, unapproved refs and content without a migration or repair', t => {
  const x = fixture(t), path = x.file('first');
  const title = readFileSync(path, 'utf8');
  for (const content of [
    Buffer.from([0xff, 0xfe, 0x41]), '', title.replace('version: 1', 'version: 2'),
    ref + ': ' + invalid(), title + 'refs:\n  OTHER: ' + invalid() + '\n',
    title + 'records: {}\n', title + 'refs:\n  ' + ref + ': ' + 'x'.repeat(4096),
  ]) {
    writeFileSync(path, content);
    const before = readFileSync(path);
    x.refuse('check', 'first', 'model');
    assert(before.equals(readFileSync(path)));
  }
});

test('a changed or partial deployment is not resolved as a default one', t => {
  const x = fixture(t);
  const file = join(x.dir('first'), 'package.json');
  const marker = join(x.dir('first'), '.binding.json');
  const before = readFileSync(file);
  writeFileSync(file, '{"dsh":{"profile":{"bundles":["unapproved"]}}}');
  x.refuse('check', 'first', 'model');
  writeFileSync(file, before);
  renameSync(marker, marker + '.withheld');
  x.refuse('check', 'first', 'model');
  x.refuse('authorize', 'first', 'model');
  assert(!existsSync(marker));
});
