import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const marker = 'private-fixture-string';

// Only tests start a process: exercise the real Node CLI without a shell,
// inherited credentials, writable paths or read access to a DSH profile.
function invoke(exit, args = [], input = '', cwd = root) {
  const result = spawnSync(process.execPath, [
    '--permission', '--allow-fs-read=' + join(cwd, 'scripts/local-eval'),
    '--allow-fs-read=' + join(cwd, 'plugin'), 'scripts/local-eval/run.mjs', ...args,
  ], { cwd, input, encoding: 'utf8', timeout: 5000, env: { DSH_HOME: marker } });
  assert.equal(result.status, exit, result.stderr);
  assert.ok(!(result.stdout + result.stderr).includes(marker));
  if (exit === 2) {
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.length > 0);
  }
  return result;
}

test('three independent desktop contracts, byte-stable and explicitly offline', () => {
  const { stdout, stderr } = invoke(0);
  assert.equal(stderr, '');
  assert.equal(invoke(0).stdout, stdout);
  const run = JSON.parse(stdout);
  assert.equal(run.scope, 'offline-synthetic');
  assert.equal(run.device, false);
  assert.equal(run.liveApi, false);
  assert.deepEqual(run.counts, { passed: 3, failed: 0, not_run: 0 });
  assert.deepEqual(run.results.map(r => r.evaluator), ['exact-markup@1', 'exact-structure@1', 'each-link-once@1']);
  assert.ok(run.results.every(r => r.evidenceRef && r.taskVersion === 1));
  assert.doesNotMatch(stdout, /<html|<link|<meta|__DSH_TRANSPORT__/);
  const empty = JSON.parse(invoke(0, ['--failed-only'], stdout).stdout);
  assert.deepEqual(empty.counts, { passed: 0, failed: 0, not_run: 3 });
  assert.deepEqual(empty.failedCaseIds, []);
});

test('a real expectation mismatch repeats only its saved case, including on chained replay', () => {
  const original = invoke(1, ['--demo']).stdout;
  const before = JSON.parse(original);
  assert.deepEqual(before.counts, { passed: 2, failed: 1, not_run: 0 });
  const rerun = invoke(1, ['--failed-only'], original).stdout;
  const after = JSON.parse(rerun);
  assert.deepEqual(after.recipe, before.recipe);
  assert.equal(after.selection, 'failed-only');
  assert.deepEqual(after.failedCaseIds, ['install-links']);
  assert.deepEqual(after.counts, { passed: 0, failed: 1, not_run: 2 });
  assert.deepEqual(after.results[2], before.results[2]);
  assert.equal(after.results[2].reason, 'mismatch');
  assert.equal(invoke(1, ['--failed-only'], rerun).stdout, rerun);
});

test('invalid receipts, unknown CLI input and private strings fail closed', () => {
  const saved = invoke(1, ['--demo']).stdout;
  for (const change of [
    r => r.recipe.version++, r => r.recipe.sha256 = '0'.repeat(64),
    r => r.failedCaseIds = [], r => r.results.pop(),
    r => r.results[1] = r.results[0], r => r.results[2].reason = 'match',
    r => r.results[0].id = '../' + marker, r => r.results[1].status = marker,
    r => r.results[2].evaluator = 'each-link-once@2', r => r.reportSha256 = '',
    r => r.results[0].command = marker, r => r.liveApi = true,
  ]) {
    const bad = JSON.parse(saved);
    change(bad);
    invoke(2, ['--failed-only'], JSON.stringify(bad));
  }
  for (const value of ['', 'null', marker, ' '.repeat(65537) + saved]) invoke(2, ['--failed-only'], value);
  invoke(2, ['--demo', '--failed-only'], saved);
  invoke(2, [marker]);
});

// Temporary test double, not a runtime extension. The first check emits a
// marker so reporting "not_run" without actually skipping it fails this test.
function isolated(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-local-eval-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'scripts/local-eval'), { recursive: true });
  mkdirSync(join(cwd, 'plugin/lib'), { recursive: true });
  for (const file of ['scripts/local-eval/run.mjs', 'scripts/local-eval/recipe.json', 'plugin/package.json']) {
    copyFileSync(join(root, file), join(cwd, file));
  }
  writeFileSync(join(cwd, 'plugin/lib/index.js'), `
    export const TRANSPORT = { kind: 'global', name: '__DSH_TRANSPORT__', value: { ownsHost: true } };
    export function viewport(input) {
      console.error('viewport called');
      return input.replace("content='width=480' name='viewport'", 'name="viewport" content="width=device-width, initial-scale=1"');
    }
    export function homescreen() { throw new Error('private-fixture-string'); }
  `);
  return cwd;
}

test('an operation error cannot leak details; passing operations genuinely do not run again', t => {
  const cwd = isolated(t);
  const first = invoke(1, [], '', cwd);
  assert.match(first.stderr, /viewport called/);
  const next = invoke(1, ['--failed-only'], first.stdout, cwd);
  assert.equal(next.stderr, '');
  assert.equal(JSON.parse(next.stdout).results[2].reason, 'operation-error');
  const path = join(cwd, 'scripts/local-eval/recipe.json');
  const original = JSON.parse(readFileSync(path, 'utf8'));
  for (const edit of [
    c => c[0].fixture += ' ', c => c[2].version++, c => c[2].expected.pop(),
  ]) {
    const copy = structuredClone(original);
    edit(copy.cases);
    writeFileSync(path, JSON.stringify(copy));
    invoke(2, ['--failed-only'], first.stdout, cwd);
  }
});

test('unknown operations, malformed expectations and duplicate or path-like IDs never run', t => {
  const cwd = isolated(t);
  const path = join(cwd, 'scripts/local-eval/recipe.json');
  const original = JSON.parse(readFileSync(path, 'utf8'));
  for (const edit of [
    c => c[1].operation = marker, c => c[0].operation = 'constructor',
    c => c[2].id = c[0].id, c => c[1].id = '../outside',
    c => c[1].command = marker, c => c[0].version = 0,
    c => c[1].expected.value = {}, c => c[2].evaluator = 'unknown@1',
    c => c[2].expected = [], c => delete c[0].expected,
  ]) {
    const copy = structuredClone(original);
    edit(copy.cases);
    writeFileSync(path, JSON.stringify(copy));
    assert.doesNotMatch(invoke(2, [], '', cwd).stderr, /viewport called/);
  }
});
