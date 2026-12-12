import { constants as flags } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { active, check, Refusal } from './policy.mjs';

function same(a, b) {
  return a.isFile() && b.isFile() && a.nlink === 1n && b.nlink === 1n &&
    a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
    a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs;
}

async function snapshot(path) {
  // No ambient file discovery; only path components of this named input.
  const parents = [];
  for (let p = dirname(path); p !== dirname(p); p = dirname(p)) parents.push(p);
  for (const p of parents.reverse()) check((await lstat(p)).isDirectory(), 'source');
  const file = await lstat(path, { bigint: true });
  check(file.isFile() && file.nlink === 1n, 'source');
  return file;
}

export function sources(signal) {
  const originals = new Map();
  const statAgain = async () => {
    try {
      for (const [path, file] of originals) {
        active(signal);
        check(same(file, await snapshot(path)), 'changed');
      }
      active(signal);
    } catch (e) {
      if (e instanceof Refusal) throw e;
      throw new Refusal('changed');
    }
  };
  async function read(input, suffix, maximum, exact) {
    active(signal);
    check(['darwin', 'linux'].includes(process.platform) && flags.O_NOFOLLOW && flags.O_NONBLOCK, 'platform');
    check(typeof input === 'string' && input.length <= 2048 && input.endsWith(suffix) &&
      !input.includes('//') && !/[:\\\x00-\x1f\x7f]/.test(input) && !input.split('/').includes('..') &&
      input.split('/').length <= 80, 'source');
    const path = resolve(input);
    check(!originals.has(path), 'source');
    try {
      const initial = await snapshot(path);
      check(initial.size > 0n && initial.size <= BigInt(maximum), 'size');
      if (exact !== undefined) check(initial.size === BigInt(exact), 'size');
      const handle = await open(path, flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK);
      try {
        check(same(initial, await handle.stat({ bigint: true })), 'changed');
        const bytes = Buffer.alloc(Number(initial.size));
        for (let offset = 0; offset < bytes.length;) {
          active(signal);
          const length = Math.min(65536, bytes.length - offset);
          const { bytesRead } = await handle.read(bytes, offset, length, offset);
          check(bytesRead > 0, 'changed');
          offset += bytesRead;
        }
        active(signal);
        check(same(initial, await handle.stat({ bigint: true })), 'changed');
        originals.set(path, initial);
        return bytes;
      } finally { await handle.close(); }
    } catch (e) {
      if (e instanceof Refusal) throw e;
      throw new Refusal('source');
    }
  }
  return { read, statAgain };
}
