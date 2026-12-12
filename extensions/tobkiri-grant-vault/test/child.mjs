// One disposable process. Synthetic inputs arrive over a pipe, never in
// arguments, environment or generated files. Report only a fixed verdict.
import childProcess from 'node:child_process';
import { webcrypto } from 'node:crypto';
import fs from 'node:fs';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { Server, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const assert = yes => { if (!yes) throw Error(); };
let denied = false, staged = false, invoked = false;
function blocked() { denied = true; throw Error(); }

function protect(input) {
  for (const op of ['spawn', 'exec', 'execFile', 'spawnSync', 'execSync', 'execFileSync', 'fork']) childProcess[op] = blocked;
  Socket.prototype.connect = Server.prototype.listen = globalThis.fetch = blocked;
  for (const api of [fs, promises]) for (const op of ['open', 'openSync', 'readFile', 'readFileSync']) {
    const original = api[op];
    if (!original) continue;
    api[op] = function (path, ...args) {
      if (typeof path === 'string' && ['.env', '.credentials.yaml'].includes(basename(path))) blocked();
      return original.apply(this, [path, ...args]);
    };
  }
  const inspect = data => {
    const bytes = Buffer.from(data);
    if ([input.access, input.refresh, input.seed, Buffer.from(input.seed, 'hex')].some(x => bytes.includes(x))) blocked();
  };
  const lockWrite = promises.writeFile;
  promises.writeFile = (path, data, options) => {
    inspect(data);
    return lockWrite(path, data, options);
  };
  const write = fs.writeFileSync, rename = fs.renameSync, sync = fs.fsyncSync;
  fs.writeFileSync = (fd, data, options) => {
    inspect(data);
    staged = true;
    if (input.fault === 'disk') throw Error(input.access);
    if (input.fault === 'truncated') return write(fd, data.subarray(0, 30), options);
    return write(fd, data, options);
  };
  fs.renameSync = (from, to) => {
    if (input.fault === 'rename') throw Error(input.refresh);
    return rename(from, to);
  };
  fs.fsyncSync = fd => {
    if (input.fault === 'sync' && fs.fstatSync(fd).isDirectory()) throw Error();
    return sync(fd);
  };
  syncBuiltinESMExports();
}

async function main() {
  assert(dirname(process.cwd()) === tmpdir() && /^dsh-grant-[a-zA-Z0-9]{6}$/.test(basename(process.cwd())));
  assert(process.env.HOME === process.cwd() && process.env.DSH_HOME === process.cwd());
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const { op, fault, access, refresh, pin, index, code } = input;
  assert(/^synthetic-[a-f0-9-]{36}$/.test(access) && /^synthetic-[a-f0-9-]{36}$/.test(refresh));
  protect(input);
  const { createVault, withVault } = await import('../lib/host.mjs');
  const key = await webcrypto.subtle.importKey('raw', Buffer.from(input.seed, 'hex'), 'AES-GCM',
    fault === 'extractable', ['encrypt', 'decrypt']);
  const other = await webcrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  let calls = 0;
  const source = { ...pin, acquire: async ids => {
    calls++;
    assert(ids.slotId === pin.slotId && ids.backendId === pin.backendId && ids.vaultId === pin.vaultId);
    if (fault === 'offline' || (fault === 'lost' && staged)) throw Error(refresh);
    if (fault === 'missing') return undefined;
    if (fault === 'changed' && staged) return other;
    return key;
  } };
  const grant = n => ({ kind: 'grant', payload: { type: 'oauth', access: access + '.' + n,
    refresh: refresh + '.' + n, expires: n } });
  const same = (value, n) => JSON.stringify(value) === JSON.stringify(grant(n));

  async function run() {
    if (op === 'create') return createVault(source);
    const status = await withVault(source, async (ctx, id) => {
      invoked = true;
      let updates = 0;
      ctx.on('credentials/record-updated', key => { if (key === id) updates++; });
      const store = ctx.credentials;
      if (op === 'check') {
        const record = await store.readRecord(id);
        assert(index === 0 ? !record : same(record, index));
        assert((await store.listRecords()).length === Number(!!index));
        assert((await store.describeRecord(id)).configured === Boolean(index));
        assert(await store.resolve('IGNORED_REF') === undefined);
        assert(!(await store.describe('IGNORED_REF')).writable);
        return record; // deliberately discarded at the Host boundary
      }
      if (op === 'refresh') {
        if (input.side) {
          assert(input.side === 'left' || input.side === 'right');
          fs.mkdirSync('.waiting-' + input.side);
          const otherSide = input.side === 'left' ? 'right' : 'left';
          for (let i = 0; i < 250 && !fs.existsSync('.waiting-' + otherSide); i++) await wait(10);
          assert(fs.existsSync('.waiting-' + otherSide));
        }
        const stored = await store.modifyRecord(id, async current => {
          const n = current.payload.expires;
          assert(same(current, n));
          await wait(90); // overlap the two independent Host writers
          return grant(n + 1);
        });
        assert(same(stored, stored.payload.expires) && updates === 1);
      } else if (op === 'noop') {
        const current = await store.modifyRecord(id, async row => { row.payload.access = 'unused'; });
        assert(same(current, 1) && updates === 0);
      } else if (op === 'exception') {
        await store.modifyRecord(id, () => { throw Error(access); });
      } else if (op === 'different') {
        await store.modifyRecord('tobkiri-oauth/other', () => grant(2));
      } else if (op === 'erase') {
        await store.deleteRecord(id);
        assert(updates === 1);
      } else if (op === 'authorize' || op === 'cancel') {
        const controller = new AbortController();
        const off = ctx.authorization.registerFlow({
          key: id, label: 'Local test', methods: [{ id: 'oauth', label: 'Synthetic' }],
          async run(session) {
            if (op === 'cancel') controller.abort();
            const next = grant(index);
            if (fault === 'format') next.payload.unrecognized = access;
            await session.commit(next);
          },
        });
        try {
          const outcome = await ctx.authorization.begin({
            key: id, signal: controller.signal,
            interaction: { notify: blocked, prompt: blocked },
          });
          if (op === 'cancel') assert(outcome.status === 'cancelled' && updates === 0);
          else assert(outcome.status === 'authorized' && updates === 1);
        } finally { off(); }
      } else assert(false);
    });
    if (op === 'check') {
      assert(JSON.stringify(status) === JSON.stringify({ configured: !!index, revision: input.revision }));
    }
  }

  let result;
  try { await run(); } catch (error) {
    assert(error.code && error.code === code && error.message === code && error.cause === undefined);
    result = error.code;
  }
  assert(result === code && !denied);
  if (input.noKey) assert(calls === 0);
  if (input.noUse) assert(!invoked);
  if (input.staged != null) assert(staged === input.staged);
}

try { await main(); process.stdout.write('OK\n'); }
catch { process.exitCode = 1; }
