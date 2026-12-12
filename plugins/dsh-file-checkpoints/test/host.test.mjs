import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, writeFile, readFile, symlink, link, rm, rename } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const host = { skip: (process.env.DSH_CHECKPOINT_HOST !== '1' || !process.getuid) && 'requires DSH runtime on POSIX' };

async function setup(t, mode = 'workspace-write', guarded = false) {
  const { Context } = await import('@deepseek-ai/cordis');
  const { service } = await import('../lib/index.js');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-guarded-checkpoints-')));
  const work = join(root, 'synthetic');
  const profile = join(root, 'profile');
  const ctx = new Context();
  t.after(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }); });
  await mkdir(work);
  await mkdir(profile);
  ctx.provide('profileContext', { dir: profile });
  ctx.provide('workspaceRegistry', { archivedSessionIds: [] });
  for (const name of ['llm', 'session-store', 'session-persistence-jsonl', 'session-data-persisted',
    'session-projection', 'system-prompt', 'tools', 'tool-registry-native', 'agent', 'agent-loop',
    'working-directory', 'sandbox-policy', 'fs-sandbox', 'tool-fs']) {
    const mod = await import('@deepseek-ai/dsh-' + name);
    await ctx.plugin(mod.default ?? mod, name === 'session-persistence-jsonl' ? { root: join(root, 'sessions') }
      : name === 'sandbox-policy' ? { mode, workspaceRoot: work } : {});
  }
  if (guarded) await ctx.plugin(await import('@deepseek-ai/dsh-fs-observation-policy'));
  const run = service(ctx);
  const signal = new AbortController().signal;
  const create = id => ctx.agentLoop.create(id, { provider: 'fixture', model: 'unused' }, { cwd: work });
  const a = await create('session-A');
  const b = await create('session-B');
  let key, n = 0;
  async function action(op, data = {}, agent = a) {
    const result = await run(agent, { op, scope: key, ...data }, signal);
    if (op === 'list' && agent === a) key = result.scope;
    return result;
  }
  async function tool(name, args, agent = a) {
    const batch = await ctx.tools.execute({ agent, signal,
      calls: [{ type: 'tool-call', id: 'call-' + (++n), name, arguments: JSON.stringify(args) }] });
    return batch.results[0].result;
  }
  async function review() {
    const { items } = await action('list');
    const { id } = items[0];
    const preview = await action('review', { id });
    return { id, token: preview.token, confirm: true, preview };
  }
  return { ctx, work, root, action, tool, review, a, b };
}

test('real tool-fs: edit, add, delete, preserve unrelated files and refuse ticket replay', host, async t => {
  const { work, action, tool, review, b } = await setup(t);
  const name = 'notes.txt', file = join(work, name);
  const other = join(work, 'other.txt');
  await writeFile(other, 'not selected');
  await action('list');
  await action('arm', { name });
  assert.equal((await tool('write', { file_path: name, content: 'first\r\n' })).isError, false);
  const create = await review();
  assert.equal(create.preview.oldText, null);
  assert.equal(await readFile(file, 'utf8'), 'first\r\n');
  assert.deepEqual((await action('list', {}, b)).items, []);
  await assert.rejects(action('restore', create, b));
  await action('restore', create);
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  await assert.rejects(action('restore', create));
  await writeFile(file, 'local first\r\n');
  await action('arm', { name });
  assert.equal((await tool('edit', { file_path: name, old_string: 'first', new_string: 'second' })).isError, false);
  const edited = await review();
  assert.equal(edited.preview.oldText, 'local first\r\n');
  assert.equal(edited.preview.newText, 'local second\r\n');
  await assert.rejects(action('restore', { ...edited, confirm: false }));
  assert.equal(await readFile(file, 'utf8'), 'local second\r\n');
  await action('restore', await review());
  assert.equal(await readFile(file, 'utf8'), 'local first\r\n');
  await action('arm', { name });
  assert.equal((await tool('apply_patch', {
    input: '*** Begin Patch\n*** Delete File: notes.txt\n*** End Patch',
  })).isError, false);
  const deleted = await review();
  assert.equal(deleted.preview.newText, null);
  await action('restore', deleted);
  assert.equal(await readFile(file, 'utf8'), 'local first\r\n');
  assert.equal(await readFile(other, 'utf8'), 'not selected');
  assert.ok((await action('list')).items.every(x => x.state === 'restored'));
});

test('staged Git content and unstaged changes survive; no index operation by the plugin', host, async t => {
  const { work, root, action, tool, review } = await setup(t);
  const git = (...args) => execFileSync('git', args, { cwd: work,
    env: { HOME: root, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '' } });
  const file = join(work, 'staged.md');
  git('init', '-q');
  await writeFile(file, 'staged\n');
  git('add', '--', 'staged.md');
  const index = await readFile(join(work, '.git', 'index'));
  await writeFile(file, 'unstaged\n');
  await action('list');
  await action('arm', { name: 'staged.md' });
  await tool('write', { file_path: 'staged.md', content: 'tool edit' });
  await action('restore', await review());
  assert.equal(await readFile(file, 'utf8'), 'unstaged\n');
  assert.deepEqual(await readFile(join(work, '.git', 'index')), index);
});

test('reject replacement before confirmation, during a policy check, and changed target during recording', host, async t => {
  const { ctx, work, action, tool, review } = await setup(t);
  const name = 'example.md', file = join(work, name);
  await action('list');
  await writeFile(file, 'start');
  await action('arm', { name });
  await tool('write', { file_path: name, content: 'edited' });
  const prepared = await review();
  await writeFile(file, 'later');
  await assert.rejects(action('restore', prepared));
  const conflict = await review();
  assert.equal(conflict.token, undefined);
  assert.ok(conflict.preview.conflict);
  assert.equal(JSON.stringify(conflict).includes('later'), false);
  assert.equal(await readFile(file, 'utf8'), 'later');
  await action('arm', { name });
  await tool('write', { file_path: name, content: 'second edit' });
  const second = await review();
  const stop = ctx.on('fs/write-intent', async (_, actor, next) => {
    if (!actor.name) await writeFile(file, 'concurrent');
    return next();
  });
  await assert.rejects(action('restore', second));
  stop();
  assert.equal(await readFile(file, 'utf8'), 'concurrent');
  assert.equal((await action('list')).items[0].state, 'uncertain');
  await action('arm', { name });
  const change = ctx.on('fs/observed', () => { writeFileSync(file, 'changed during tool'); });
  await tool('write', { file_path: name, content: 'third edit' });
  change();
  assert.equal((await action('list')).items[0].state, 'incomplete');
  assert.equal(await readFile(file, 'utf8'), 'changed during tool');
});

test('selection does not follow links, cross directory identity, authorize strangers or relax observation policy', host, async t => {
  const { work, action, tool, b } = await setup(t, 'workspace-write', true);
  const dir = join(work, 'docs');
  const file = join(dir, 'note.txt');
  await mkdir(dir);
  await writeFile(file, 'ordinary');
  await action('list');
  await symlink(dir, join(work, 'linked'));
  await symlink(file, join(work, 'alias.txt'));
  await link(file, join(work, 'hard.txt'));
  for (const name of ['../outside.txt', 'linked/note.txt', 'alias.txt', 'hard.txt', 'docs/note.txt']) {
    await assert.rejects(action('arm', { name }));
  }
  await rm(join(work, 'hard.txt'));
  await action('arm', { name: 'docs/note.txt' });
  const denied = await tool('write', { file_path: 'docs/note.txt', content: 'denied' });
  assert.equal(denied.isError, true);
  assert.equal(await readFile(file, 'utf8'), 'ordinary');
  await action('list');
  await action('arm', { name: 'docs/note.txt' });
  await tool('read', { file_path: 'docs/note.txt' }, b);
  assert.equal((await action('list')).selected, 'docs/note.txt');
  await rename(dir, join(work, 'earlier'));
  await mkdir(dir);
  await writeFile(file, 'new directory');
  await tool('read', { file_path: 'docs/note.txt' });
  assert.equal((await tool('write', { file_path: 'docs/note.txt', content: 'blocked' })).isError, true);
  assert.equal(await readFile(file, 'utf8'), 'new directory');
});

test('reject a read-only session, cross-origin, non-loopback and navigation requests', host, async t => {
  const { action } = await setup(t, 'read-only');
  await assert.rejects(action('list'));
  const { localRequest } = await import('../lib/index.js');
  const headers = { host: '127.0.0.1:4200', origin: 'http://127.0.0.1:4200', 'sec-fetch-site': 'same-origin',
    'x-tobkiri-checkpoint': '1', 'content-type': 'application/json' };
  const make = (overrides, method = 'POST') => new Request('http://dsh.internal/api/tobkiri-file-checkpoints',
    { method, headers: { ...headers, ...overrides } });
  assert.equal(localRequest(make({})), true);
  for (const request of [make({}, 'GET'), make({ origin: 'null' }), make({ 'sec-fetch-site': 'cross-site' }),
    make({ host: 'example.invalid', origin: 'http://example.invalid' }), make({ 'x-tobkiri-checkpoint': '' })]) {
    assert.equal(localRequest(request), false);
  }
});

test('same bytes at a different version, a new link or reappearing path refuse undo', host, async t => {
  const { work, action, tool, review } = await setup(t);
  const name = 'chosen.txt', file = join(work, name);
  const replacement = join(work, 'replacement.txt');
  await action('list');
  await action('arm', { name });
  await tool('write', { file_path: name, content: 'same text' });
  const ticket = await review();
  await writeFile(replacement, 'same text');
  await rename(replacement, file);
  await assert.rejects(action('restore', ticket));
  assert.equal(await readFile(file, 'utf8'), 'same text');
  await action('arm', { name });
  await tool('write', { file_path: name, content: 'next' });
  const second = await review();
  await rename(file, replacement);
  await symlink(replacement, file);
  await assert.rejects(action('restore', second));
  assert.equal(await readFile(replacement, 'utf8'), 'next');
  await rm(file);
  await rename(replacement, file);
  await action('arm', { name });
  await tool('apply_patch', { input: '*** Begin Patch\n*** Delete File: chosen.txt\n*** End Patch' });
  const deleted = await review();
  await writeFile(file, 'new owner version');
  await assert.rejects(action('restore', deleted));
  assert.equal(await readFile(file, 'utf8'), 'new owner version');
});
