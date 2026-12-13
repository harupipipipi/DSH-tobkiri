// Private test worker. No browser, remote admission or real credential source.
import './offline.mjs';
import { lstatSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Context } from '@deepseek-ai/cordis';
import { credentialKey } from '@deepseek-ai/dsh-credentials';
import Local from '@deepseek-ai/dsh-credentials-local';
import { fixture, marker } from './fixture.mjs';

const check = ok => { if (!ok) throw Error(); };
const root = process.cwd();
const scenario = process.argv[2];
const slot = credentialKey('tobkiri-handoff-contract', 'demo-account');
const output = value => process.stdout.write(JSON.stringify(value) + '\n');
const cases = new Set([
  'status', 'retry', 'invalid', 'normal', 'expired', 'revoked', 'new-generation', 'wrong-issuer',
  'wrong-claimant', 'wrong-challenge', 'wrong-device', 'tamper', 'inner-binding', 'wrong-aad', 'replay',
  'race', 'occupied', 'before-write-revoke', 'write-failed', 'rename-before', 'rename-after', 'crash',
  'post-write-revoke', 'post-write-cancel', 'post-write-expire', 'post-write-error', 'replaced',
  'corrupt-disk', 'lost-ack', 'wrong-ack', 'post-read-revoke', 'late-revoke',
]);
const states = new Set(['cancelled', 'denied', 'expired', 'revoked', 'refused', 'write_failed',
  'verified', 'pending', 'unknown_after_commit']);

// Only the parent's fresh private test directory, with two fixed filenames.
// Never open the standard credentials document, even to check for existence.
function isolated() {
  check(dirname(root) === tmpdir() && /^dsh-fixture106-[A-Za-z0-9]{6}$/.test(basename(root)));
  check(process.env.HOME === root && process.env.DSH_HOME === root);
  check((lstatSync(root).mode & 0o777) === 0o700);
  for (const name of readdirSync(root)) {
    check(name === 'source.yml' || name === 'target.yml');
    const stat = lstatSync(join(root, name));
    check(stat.isFile() && stat.nlink === 1 && (stat.mode & 0o777) === 0o600);
  }
}

async function store(side, operation) {
  const ctx = new Context();
  try {
    await ctx.plugin(Local, { path: join(root, side + '.yml'), dshHome: root, watch: false });
    return await operation(ctx.credentials);
  } finally { await ctx.fiber.dispose(); }
}

async function status() {
  const source = await store('source', c => c.readRecord(slot));
  const target = await store('target', c => c.describeRecord(slot));
  check(source?.kind === 'grant' && Array.isArray(source.payload) && source.payload.length === 3
    && /^[a-f0-9]{64}$/.test(source.payload[0]) && states.has(source.payload[1])
    && [null, 'cancelled', 'revoked', 'expired'].includes(source.payload[2]));
  // No keys survive a cold restart. A stored target record alone cannot
  // reconstruct an ACK or prove availability of the original payload.
  const state = source.payload[1];
  return { source: state === 'pending' ? 'unknown_after_commit' : state,
    reason: source.payload[2], target: target.configured ? 'present_unverified' : 'empty' };
}

async function exercise(lines, pair) {
  const { review, digest } = pair;
  let tick = 0, generation = 1, revoked = false, cancelled = false;
  const stats = { offers: 0, confirmedWrites: 0, readbacks: 0, notifications: 0, replays: 0 };
  const stop = () => cancelled ? 'cancelled' : revoked || generation !== review.generation ? 'revoked'
    : tick >= review.expiresAt ? 'expired' : null;
  let reserved = false;
  const finish = async state => {
    let recorded = false;
    await store('source', c => c.modifyRecord(slot, async current => {
      if (reserved ? current?.payload[0] !== digest || current.payload[1] !== 'pending' : current !== undefined) return;
      recorded = true;
      return { kind: 'grant', payload: [digest, state, stop()] };
    }));
    check(recorded);
    reserved = state === 'pending';
    return { state, ...stats };
  };

  output({ review });
  const line = (await lines.next()).value;
  if (line === 'cancel') return finish('cancelled');
  if (!line || line.length > 1024) return finish('denied');
  // Exact canonical confirmation: no extra fields or duplicate JSON keys.
  if (line !== JSON.stringify({ choice: 'confirm', review })) {
    return finish('denied');
  }
  if (scenario === 'expired') tick = review.expiresAt;
  if (scenario === 'revoked') revoked = true;
  if (scenario === 'new-generation') generation++;
  if (stop()) return finish(stop());

  // Reserve before issuing. A crash with only a reservation is ambiguous;
  // re-opening this test instance is never permission to send again.
  await finish('pending');
  const offer = pair.issue(review, scenario);
  if (!offer) return finish('refused');
  stats.offers++;
  check(pair.issue(review, scenario) === null);
  const sealed = pair.receive(offer, scenario);
  if (!sealed) return finish('refused');

  if (scenario === 'occupied') {
    await store('target', c => c.modifyRecord(slot, async () => ({ kind: 'grant', payload: ['occupied'] })));
  }
  // A returned record is NOT proof that this caller inserted it. Only the
  // winner of the empty-slot mutation may attempt read-back and issue an ACK.
  async function save() {
    let chosen = false;
    try {
      return await store('target', async c => {
        const returned = await c.modifyRecord(slot, async current => {
          if (current !== undefined) return;
          if (scenario === 'before-write-revoke') revoked = true;
          if (stop()) return;
          if (scenario === 'write-failed') throw Error();
          chosen = true;
          return sealed;
        });
        if (!chosen) {
          if (returned !== undefined) stats.replays++; // existing data, not a second insert
          return 'no_insert';
        }
        stats.confirmedWrites++;
        if (scenario === 'crash') process.exit(46);
        if (scenario === 'post-write-revoke') revoked = true;
        if (scenario === 'post-write-cancel') cancelled = true;
        if (scenario === 'post-write-expire') tick = review.expiresAt;
        if (scenario === 'post-write-error') throw Error();
        if (scenario === 'replaced' || scenario === 'corrupt-disk') {
          // A different Host changes ONLY the synthetic test record.
          await store('target', other => other.modifyRecord(slot, async old => {
            const payload = old.payload.slice();
            payload[scenario === 'replaced' ? 0 : 2] = 'changed';
            return { kind: 'grant', payload };
          }));
          check(JSON.stringify(await c.readRecord(slot)) === JSON.stringify(sealed));
        }
        if (stop()) return 'unknown_after_commit';
        // Reopen, reconcile and verify while holding the official writer
        // lock. Returning undefined leaves the stored record untouched.
        let ack;
        await store('target', other => other.modifyRecord(slot, async current => {
          stats.readbacks++;
          if (scenario === 'post-read-revoke') revoked = true;
          if (!stop()) ack = pair.receipt(current, offer, scenario);
        }));
        if (!ack || stop() || scenario === 'lost-ack') return 'unknown_after_commit';
        stats.notifications++;
        if (scenario === 'late-revoke') revoked = true;
        return pair.verifyReceipt(ack, offer) && !stop() ? 'verified' : 'unknown_after_commit';
      });
    } catch {
      if (!chosen) return 'write_failed';
      // The same exception can occur on either side of atomic rename.
      // Only a fresh confirmed absence in this isolated slot is a clean failure.
      try {
        const current = await store('target', c => c.describeRecord(slot));
        if (!current.configured) return 'write_failed';
      } catch { /* absence is unproven */ }
      return 'unknown_after_commit';
    }
  }
  const results = scenario === 'race' ? await Promise.all([save(), save()]) : [await save()];
  if (scenario === 'replay') check(await save() === 'no_insert');
  if (stats.confirmedWrites > 1 || stats.notifications > 1) throw Error();
  if (results.includes('unknown_after_commit')) return finish('unknown_after_commit');
  if (results.includes('verified')) return finish('verified');
  return finish(stop() ?? (results.includes('write_failed') ? 'write_failed' : 'refused'));
}

async function main() {
  check(cases.has(scenario) && process.argv.length === 3);
  isolated();
  if (scenario === 'status') return output(await status());
  if (readdirSync(root).length !== 0) return output({ state: 'already_started' });
  const input = createInterface({ input: process.stdin, terminal: false });
  const lines = input[Symbol.asyncIterator]();
  try {
    const first = (await lines.next()).value;
    if (first !== JSON.stringify({ device: 'fixture-B', provider: 'demo-provider', account: 'demo-account', value: marker })) {
      return output({ state: 'invalid_selection' });
    }
    const pair = fixture(marker);
    try { output(await exercise(lines, pair)); } finally { pair.dispose(); }
  } finally { input.close(); }
}

main().catch(() => { process.exitCode = 1; });
