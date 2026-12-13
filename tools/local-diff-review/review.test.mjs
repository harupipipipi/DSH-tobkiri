import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url));

function fixture(t, separate = false, { unborn = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, 'checkout');
  const store = join(dir, 'reviews');
  const meta = separate ? join(dir, 'metadata') : join(repo, '.git');
  mkdirSync(repo);
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: dir,
    GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '' };
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' });
  const put = (path, text) => writeFileSync(join(repo, path), text);
  git('init', '-q', ...(separate ? ['--separate-git-dir=' + meta] : []));
  if (unborn) return { repo, store, meta, dir, put, git, run, fail };
  put('file name', 'base\n');
  put('remove', 'deleted text\n');
  put('.gitignore', 'ignored\n');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture');

  function run(command, ...args) {
    const r = spawnSync(process.execPath, [cli, command, repo, store, ...args], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  }
  function fail(command, dest, ...args) {
    const r = spawnSync(process.execPath, [cli, command, repo, dest, ...args], { env, encoding: 'utf8' });
    assert.equal(r.status, 1, r.stdout);
    return r.stderr;
  }
  return { repo, store, meta, dir, put, git, run, fail };
}

test('CLI pins two layers, deletion and only selected untracked text; checkout stays intact', t => {
  const { repo, store, meta, put, git, run } = fixture(t);
  put('file name', 'index\n');
  git('add', 'file name');
  put('file name', 'workspace\n');
  unlinkSync(join(repo, 'remove'));
  put('資料.txt', '選択した行\n');
  put('other', 'not selected\n');
  const before = () => [git('rev-parse', 'HEAD'), git('show-ref'), readFileSync(join(meta, 'index')),
    readdirSync(repo), readFileSync(join(repo, 'file name')), readFileSync(join(repo, '資料.txt'))];
  const expected = before();
  const id = run('pin', '--untracked', '資料.txt');
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(run('pin', '--untracked', '資料.txt'), id);
  assert.match(run('list'), new RegExp(id));
  const text = run('show', id);
  assert.match(text, /MATCH/);
  assert.match(text, /staged M · file name[\s\S]*-base\n\+index/);
  assert.match(text, /unstaged M · file name[\s\S]*-index\n\+workspace/);
  assert.match(text, /unstaged D · remove[\s\S]*-deleted text/);
  assert.match(text, /new file mode 100644[\s\S]*\+選択した行/);
  assert.doesNotMatch(text, /not selected/);
  assert.deepEqual(before(), expected);
  assert.deepEqual(readdirSync(store), [id + '.json']);
  if (process.platform !== 'win32') assert.equal(statSync(join(store, id + '.json')).mode & 0o777, 0o600);
});

test('findings and reported checks stay on the old ID, revision conflicts and stale writes fail closed', t => {
  const { store, put, run, fail } = fixture(t);
  put('file name', 'fixed text\n');
  const id = run('pin');
  const original = readFileSync(join(store, id + '.json'));
  run('note', id, '--revision', '0', '--file', 'file name', '--finding', 'boundary unchecked');
  assert.match(fail('note', store, id, '--revision', '0', '--finding', 'duplicate'), /Revision conflict/);
  run('note', id, '--revision', '1', '--check', 'fixture regression', '--result', 'fail');
  assert.equal(run('pin'), id);
  put('file name', 'changed after review\n');
  const view = run('show', id);
  assert.match(view, /STALE/);
  assert.match(view, /revision: 2/);
  assert.match(view, /boundary unchecked/);
  assert.match(view, /fail\nfixture regression/);
  assert.match(view, /\+fixed text/);
  assert.doesNotMatch(view, /changed after review|duplicate/);
  assert.match(fail('note', store, id, '--revision', '2', '--finding', 'late'), /Stale/);
  assert.deepEqual(readFileSync(join(store, id + '.json')), original);
  const other = run('pin');
  assert.notEqual(other, id);
  assert.doesNotMatch(run('show', other), /boundary unchecked/);
});

test('scope, selected untracked edits and staging-only changes are distinguished', t => {
  const { put, git, run } = fixture(t);
  put('file name', 'v1\n');
  put('selected', 'alpha\n');
  const args = ['--path', 'file name', '--untracked', 'selected'];
  const id = run('pin', ...args);
  put('remove', 'out of scope\n');
  put('unselected', 'untracked\n');
  assert.match(run('show', id), /MATCH/);
  put('selected', 'omega\n');
  assert.match(run('show', id, '--file', 'selected'), /STALE[\s\S]*\+alpha/);
  const next = run('pin', ...args);
  git('add', 'file name');
  assert.match(run('show', next), /STALE/);
});

test('explicit omissions are visible and do not copy unavailable, private or excluded content', t => {
  const { put, run, store } = fixture(t);
  put('file name', 'excluded text');
  put('ignored', 'ignored text');
  put('large', 'x'.repeat(256 * 1024 + 1));
  put('.env.local', 'private text');
  put('binary', Buffer.from('a\0binary text'));
  const id = run('pin', '--exclude', 'file name',
    ...['ignored', 'large', '.env.local', 'binary', 'missing'].flatMap(file => ['--untracked', file]));
  const output = run('show', id);
  for (const reason of ['PARTIAL', 'ignored-or-not-untracked', 'excluded', 'unavailable',
    'too-large', 'sensitive-name', 'binary']) assert.ok(output.includes(reason), reason);
  assert.doesNotMatch(readFileSync(join(store, id + '.json'), 'utf8'), /excluded text|ignored text|private text|binary text|x{100}/);
});

test('repository paths and review storage cannot escape through links, Git metadata or parent components',
  { skip: process.platform === 'win32' }, t => {
    const { dir, repo, meta, put, store, run, fail } = fixture(t, true);
    put('file name', 'edit');
    const inside = join(repo, 'no-store');
    symlinkSync(repo, join(dir, 'alias'), 'dir');
    symlinkSync(dir, join(repo, 'outside'), 'dir');
    writeFileSync(join(dir, 'external'), 'outside text');
    for (const dest of [inside, join(dir, 'alias', 'no-store'), join(meta, 'no-store')]) {
      assert.match(fail('pin', dest), /outside/);
      assert.ok(!existsSync(dest));
    }
    for (const path of ['../external', '/absolute', '.git/config', 'nested/../file']) {
      assert.match(fail('pin', store, '--untracked', path), /relative/);
    }
    const id = run('pin', '--untracked', 'outside/external');
    assert.match(run('show', id), /symlink/);
    assert.doesNotMatch(readFileSync(join(store, id + '.json'), 'utf8'), /outside text/);
  });

test('viewer escapes text, detects a broken seal and refuses a different root', t => {
  const { put, store, run, fail } = fixture(t);
  put('file name', 'a <tag> & more\n');
  const id = run('pin');
  const html = run('show', id, '--html');
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /a &lt;tag&gt; &amp; more/);
  assert.doesNotMatch(html, /<tag>/);
  assert.match(fixture(t).fail('show', store, id), /another checkout/);
  const path = join(store, id + '.json');
  const object = JSON.parse(readFileSync(path, 'utf8'));
  object.data.files[0].diff = 'changed';
  writeFileSync(path, JSON.stringify(object));
  assert.match(fail('show', store, id), /integrity/);
});

test('unavailable current data leaves the pinned view accessible without claiming a match', t => {
  const { put, git, store, run, fail } = fixture(t);
  put('file name', 'inspect me\n');
  const id = run('pin');
  git('config', 'filter.fixture.clean', '');
  assert.match(run('show', id), /UNKNOWN[\s\S]*\+inspect me/);
  assert.match(fail('pin', store), /filters are unsupported/);
  assert.match(fail('note', store, id, '--revision', '0', '--finding', 'late'), /unavailable/);
});

test('a file becoming a directory does not include excluded descendants in its parent diff', t => {
  const { repo, put, git, run } = fixture(t);
  unlinkSync(join(repo, 'remove'));
  mkdirSync(join(repo, 'remove'));
  put('remove/private', 'omitted child');
  put('remove/public', 'included child');
  git('add', '-A', '--', 'remove');
  const id = run('pin', '--exclude', 'remove/private');
  const view = run('show', id);
  assert.match(view, /file-directory-transition/);
  assert.doesNotMatch(view, /omitted child/);
  assert.match(view, /included child/);
});

test('unborn: an entirely omitted review has no measured match, including in saved note context', t => {
  const { put, run } = fixture(t, false, { unborn: true });
  put('large.txt', 'a'.repeat(256 * 1024 + 1));
  put('skip.txt', 'not reviewed\n');
  const id = run('pin', '--untracked', 'large.txt', '--untracked', 'skip.txt', '--exclude', 'skip.txt');
  run('note', id, '--revision', '0', '--file', 'large.txt', '--check', 'over limit', '--result', 'skipped');
  put('large.txt', 'b'.repeat(256 * 1024 + 1));
  for (const format of [[], ['--html']]) {
    const view = run('show', id, ...format);
    assert.match(view, /HEAD: unborn/);
    assert.match(view, /PARTIAL.*0件.*未照合/);
    assert.doesNotMatch(view, /MATCH|一致|not reviewed/);
    assert.match(view, /固定版の取得: 0\/2 件.*too-large: 1.*excluded: 1/);
    assert.match(view, /\[large.txt\]（差分未取得・内容未照合）.*skipped/);
  }
});

test('unborn: an oversized current file does not replace the pin or relabel its findings', t => {
  const { put, run, fail, store } = fixture(t, false, { unborn: true });
  put('picked.txt', 'original line\n');
  const id = run('pin', '--untracked', 'picked.txt');
  run('note', id, '--revision', '0', '--file', 'picked.txt', '--finding', 'earlier finding');
  put('other.txt', 'out of scope\n');
  assert.match(run('show', id), /MATCH/);
  assert.match(fail('show', store, id, '--file', 'other.txt'), /not in the selected snapshot/);
  put('picked.txt', 'later line\n' + 'b'.repeat(256 * 1024));
  for (const format of [[], ['--html']]) {
    const view = run('show', id, '--file', 'picked.txt', ...format);
    assert.match(view, /STALE/);
    assert.match(view, /固定版の取得: 1\/1 件/);
    assert.match(view, /現在の取得: 0\/1 件.*too-large: 1/);
    assert.ok(view.includes('記録の対象: 固定版 ' + id));
    assert.match(view, /earlier finding[\s\S]*\+original line/);
    assert.doesNotMatch(view, /later line|other\.txt|out of scope/);
  }
  assert.match(fail('note', store, id, '--revision', '1', '--finding', 'late'), /Stale/);
  assert.doesNotMatch(run('show', run('pin', '--untracked', 'picked.txt')), /earlier finding/);
});

test('unborn: filtered view retains scope totals and marks the omitted part of a whole-review note', t => {
  const { put, run } = fixture(t, false, { unborn: true });
  const paths = Array.from({ length: 9 }, (_, i) => 'part-' + i + '.txt');
  for (const path of paths) put(path, 'x'.repeat(256 * 1024 - 1) + '\n');
  const id = run('pin', ...paths.flatMap(p => ['--untracked', p]));
  run('note', id, '--revision', '0', '--finding', 'partial scope');
  const view = run('show', id, '--file', paths.at(-1));
  assert.match(view, /PARTIAL/);
  assert.match(view, /固定版の取得: 7\/9 件.*patch-limit: 2/);
  assert.match(view, /表示中の固定差分: part-8\.txt \/ 0\/1 件.*patch-limit: 1/);
  assert.match(view, /\[全体\]（一部未取得）/);
  assert.match(view, /未取得: patch-limit/);
  assert.doesNotMatch(view, /x{100}/);
});

test('unborn: too many current changes keep the pinned finding with an explicit count limit', t => {
  const { put, run, git } = fixture(t, false, { unborn: true });
  put('selected.txt', 'initial\n');
  const id = run('pin', '--untracked', 'selected.txt');
  run('note', id, '--revision', '0', '--finding', 'prior scope');
  const paths = Array.from({ length: 100 }, (_, i) => 'later-' + i + '.txt');
  for (const path of paths) put(path, 'later text\n');
  git('add', '--', ...paths);
  const view = run('show', id);
  assert.match(view, /UNKNOWN/);
  assert.match(view, /現在の取得: 未取得.*上限 100 件/);
  assert.ok(view.includes('記録の対象: 固定版 ' + id));
  assert.match(view, /prior scope[\s\S]*\+initial/);
  assert.doesNotMatch(view, /later-|later text|MATCH/);
});
