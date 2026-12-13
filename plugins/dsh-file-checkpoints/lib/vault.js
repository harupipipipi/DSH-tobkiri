import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readdir, realpath, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { check, maybe, maxBytes, pathParts, plain, sha, stamp } from './files.js';

export const capacity = 12;
export const ttl = 7 * 86400000;
const names = ['before', 'after', 'saved', 'complete', 'claimed', 'restored'];
const idPattern = /^(\d{13})-[0-9a-f-]{36}$/;
const privateEntry = st => st && st.uid === BigInt(process.getuid()) && !(st.mode & 0o077n);

async function folder(path, create) {
  if (create) {
    try { await mkdir(path, { mode: 0o700 }); }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  const st = await maybe(path);
  check(privateEntry(st) && st.isDirectory() && await realpath(path) === path, '専用保管庫の所有者とアクセス権を確認してください。');
  return path;
}

// Write-once files; a crash without a complete/verified result cannot authorize
// restoration. Creating a claim is exclusive even across two Host processes.
export async function append(dir, file, value) {
  check(names.includes(file));
  await folder(dir, false);
  const out = await open(join(dir, file), 'wx', 0o600);
  try {
    await out.writeFile(value instanceof Uint8Array ? value : JSON.stringify(value));
    await out.sync();
  } finally { await out.close(); }
  const parent = await open(dir, 'r');
  try { await parent.sync(); } finally { await parent.close(); }
}

async function read(dir, key, max = 4096) {
  await folder(dir, false);
  const fd = await open(join(dir, key), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await fd.stat({ bigint: true });
    check(privateEntry(st) && st.isFile() && st.nlink === 1n && st.size <= BigInt(max));
    const buf = Buffer.alloc(max + 1);
    const { bytesRead } = await fd.read(buf, 0, buf.length, 0);
    check(bytesRead === Number(st.size));
    return buf.subarray(0, bytesRead);
  } finally { await fd.close(); }
}

function ageOf(id) {
  check(typeof id === 'string');
  const match = idPattern.exec(id);
  check(match);
  const age = Date.now() - Number(match[1]);
  return { time: +match[1], expired: age < 0 || age >= ttl };
}

export function vaultFor(profile) {
  const base = join(profile, 'tobkiri-file-checkpoints');
  async function home(scope) {
    const owner = await maybe(profile);
    check(owner?.isDirectory() && owner.uid === BigInt(process.getuid()) && !(owner.mode & 0o022n)
      && await realpath(profile) === profile && /^[a-f0-9]{64}$/.test(scope.key), 'DSH のローカルプロファイルが必要です。');
    return folder(join(await folder(base, true), scope.key), true);
  }
  async function describe(scope, id) {
    const { time, expired } = ageOf(id);
    const dir = await folder(join(await home(scope), id), false);
    const entries = await readdir(dir);
    const state = expired ? 'expired' : entries.includes('restored') ? 'restored' :
      entries.includes('claimed') ? 'uncertain' : entries.includes('complete') ? 'ready' : 'incomplete';
    if (expired || !entries.includes('saved')) return { id, dir, time, state };
    if (state === 'restored') check(entries.includes('claimed') && Number.isSafeInteger(JSON.parse(await read(dir, 'restored')).at));
    if (state === 'ready') check(typeof JSON.parse(await read(dir, 'complete')).parents === 'string');
    const { name, before } = JSON.parse(await read(dir, 'saved'));
    pathParts(name);
    return { id, dir, time, name, before, state };
  }
  async function list(scope) {
    const ids = (await readdir(await home(scope))).filter(i => idPattern.test(i)).sort().reverse();
    return Promise.all(ids.map(async id => {
      try {
        const { name, time, state } = await describe(scope, id);
        return { id, name, time, state };
      } catch { return { id, state: 'incomplete', time: ageOf(id).time }; }
    }));
  }
  async function begin(scope, name, before) {
    check((await list(scope)).length < capacity, '保管庫の上限です。不要な記録を個別に破棄してください。');
    const id = Date.now() + '-' + randomUUID();
    const dir = join(await home(scope), id);
    await mkdir(dir, { mode: 0o700 });
    if (before.bytes !== null) await append(dir, 'before', before.bytes);
    await append(dir, 'saved', { name, before: stamp(before) });
    return { dir, id };
  }
  async function complete({ dir, id }, after) {
    check(!ageOf(id).expired);
    if (after.bytes !== null) await append(dir, 'after', after.bytes);
    await append(dir, 'complete', stamp(after));
  }
  async function record(scope, id) {
    const r = await describe(scope, id);
    check(r.state === 'ready' && r.name, '期限切れ・未確定・使用済みの記録は復元できません。');
    const after = JSON.parse(await read(r.dir, 'complete'));
    check(after.parents === r.before.parents && after.hash !== r.before.hash);
    async function content(file, ref) {
      if (ref.version === null) { check(ref.hash === null); return null; }
      check(typeof ref.version === 'string' && !ageOf(id).expired);
      const bytes = await read(r.dir, file, maxBytes);
      check(sha(bytes) === ref.hash);
      return plain(bytes);
    }
    return { ...r, after, oldText: await content('before', r.before), newText: await content('after', after) };
  }
  async function discard(scope, id) {
    ageOf(id);
    const dir = await folder(join(await home(scope), id), false);
    const files = await readdir(dir);
    for (const file of files) {
      check(names.includes(file));
      const st = await maybe(join(dir, file));
      check(privateEntry(st) && st.isFile() && st.nlink === 1n);
    }
    // Never roll an interrupted restore back into an available record.
    for (const file of ['complete', ...names.filter(x => x !== 'complete')]) {
      if (files.includes(file)) await unlink(join(dir, file));
    }
    await rmdir(dir);
  }
  return { list, begin, complete, record, discard };
}
