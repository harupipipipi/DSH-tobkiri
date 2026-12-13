// This parent plays a synthetic owner. No real user input or credential path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { marker } from './fixture.mjs';

const worker = fileURLToPath(new URL('worker.mjs', import.meta.url));
const selection = { device: 'fixture-B', provider: 'demo-provider', account: 'demo-account', value: marker };

function demo(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-fixture106-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  function disk() {
    return readdirSync(cwd).map(name => {
      assert(['source.yml', 'target.yml'].includes(name));
      const bytes = readFileSync(join(cwd, name));
      assert(!bytes.includes(marker) && !bytes.includes('PRIVATE KEY'));
      assert.equal(statSync(join(cwd, name)).mode & 0o777, 0o600);
      return bytes;
    });
  }
  async function run(scenario, change) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [worker, scenario], {
        cwd, env: { HOME: cwd, DSH_HOME: cwd }, timeout: 8000, stdio: ['pipe', 'pipe', 'pipe'],
      });
      const fail = () => reject(Error('Isolated fixture failed: ' + scenario));
      child.on('error', fail);
      child.on('close', code => {
        if (scenario === 'crash' && code === 46 && reviewed && !pending && !result) return resolve();
        if (code !== 0 || pending || !result) return fail();
        if (result.offers !== undefined && !reviewed) return fail();
        resolve(result);
      });
      child.stderr.on('data', fail);
      child.stdin.on('error', fail);
      let pending = '', reviewed = false, result;
      child.stdout.on('data', chunk => {
        pending += chunk.toString('utf8');
        if (pending.length > 4096 || pending.includes(marker)) return fail();
        while (pending.includes('\n')) {
          const end = pending.indexOf('\n');
          let item;
          try { item = JSON.parse(pending.slice(0, end)); } catch { return fail(); }
          pending = pending.slice(end + 1);
          if (!item.review) {
            if (result) return fail();
            result = item;
            continue;
          }
          if (reviewed || result || scenario === 'status') return fail();
          reviewed = true;
          const { review } = item;
          if (review.provider !== selection.provider || review.account !== selection.account
            || review.device !== selection.device || review.generation !== 1 || review.expiresAt !== 30_000
            || review.purpose !== 'fixture-106/receive/v1' || review.source === review.target
            || ![review.source, review.target].every(id => /^[0-9a-f]{64}$/.test(id))
            || ![review.id, review.challenge].every(id => /^[0-9a-f-]{36}$/.test(id))) return fail();
          if (change === 'missing') child.stdin.end();
          else if (change === 'cancel') child.stdin.end('cancel\n');
          else if (change === 'duplicate-key') {
            child.stdin.end('{"choice":"deny","choice":"confirm","review":' + JSON.stringify(review) + '}\n');
          }
          else {
            if (change) review[change] = 'other';
            child.stdin.end(JSON.stringify({ choice: 'confirm', review }) + '\n');
          }
        }
      });
      if (scenario === 'status') child.stdin.end();
      else {
        const first = scenario === 'invalid' ? { ...selection, value: 'different' } : selection;
        child.stdin.write(JSON.stringify(first) + '\n');
      }
    });
  }
  return { disk, run };
}

async function verify(t, scenario, state, counts, change) {
  const d = demo(t);
  const actual = await d.run(scenario, change);
  const [offers, writes, readbacks, notifications, replays = 0] = counts;
  assert.deepEqual(actual, { state, offers, confirmedWrites: writes, readbacks, notifications, replays }, scenario);
  const before = d.disk();
  const target = writes || scenario === 'occupied' || scenario === 'rename-after' ? 'present_unverified' : 'empty';
  const reason = scenario.endsWith('revoke') || state === 'revoked' ? 'revoked'
    : scenario === 'post-write-cancel' ? 'cancelled'
    : scenario === 'post-write-expire' || state === 'expired' ? 'expired' : null;
  assert.deepEqual(await d.run('status'), { source: state, target, reason }, scenario);
  assert.deepEqual(await d.run('retry'), { state: 'already_started' });
  const after = d.disk();
  assert.equal(before.length, after.length);
  before.forEach((file, i) => assert(file.equals(after[i])));
}

test('fixed fixture only; an arbitrary value never starts review', async t => {
  const d = demo(t);
  assert.deepEqual(await d.run('invalid'), { state: 'invalid_selection' });
  assert.equal(d.disk().length, 0);
});

test('no second confirmation, no packet; every review field is bound', async t => {
  for (const changed of ['missing', 'duplicate-key', 'purpose', 'device', 'source', 'target', 'provider', 'account',
    'id', 'challenge', 'generation', 'expiresAt']) {
    await verify(t, 'normal', 'denied', [0, 0, 0, 0], changed);
  }
  await verify(t, 'normal', 'cancelled', [0, 0, 0, 0], 'cancel');
});

test('revoked, generation change, expiry and untrusted claims are refused before release', async t => {
  for (const scenario of ['revoked', 'new-generation', 'expired', 'wrong-claimant', 'wrong-challenge']) {
    const state = scenario === 'expired' ? 'expired' : scenario.startsWith('wrong') ? 'refused' : 'revoked';
    await verify(t, scenario, state, [0, 0, 0, 0]);
  }
});

test('only the pinned receiver can open the authenticated, context-bound fixture', async t => {
  for (const scenario of ['wrong-device', 'wrong-issuer', 'tamper', 'wrong-aad', 'inner-binding']) {
    await verify(t, scenario, 'refused', [1, 0, 0, 0]);
  }
});

test('one read-back-verified ACK; racing Hosts and replays do not write twice', async t => {
  await verify(t, 'normal', 'verified', [1, 1, 1, 1]);
  await verify(t, 'replay', 'verified', [1, 1, 1, 1, 1]);
  await verify(t, 'race', 'verified', [1, 1, 1, 1, 1]);
  await verify(t, 'occupied', 'refused', [1, 0, 0, 0, 1]);
});

test('a pre-write failure or revocation leaves the receiver empty', async t => {
  await verify(t, 'write-failed', 'write_failed', [1, 0, 0, 0]);
  await verify(t, 'before-write-revoke', 'revoked', [1, 0, 0, 0]);
});

test('a change under another Host or corruption defeats cached read-back; no ACK', async t => {
  for (const scenario of ['replaced', 'corrupt-disk']) {
    await verify(t, scenario, 'unknown_after_commit', [1, 1, 1, 0]);
  }
});

test('cancellation, revocation, expiration and errors after commit are not success or rollback', async t => {
  for (const scenario of ['post-write-cancel', 'post-write-revoke', 'post-write-expire', 'post-write-error']) {
    await verify(t, scenario, 'unknown_after_commit', [1, 1, 0, 0]);
  }
  await verify(t, 'post-read-revoke', 'unknown_after_commit', [1, 1, 1, 0]);
  await verify(t, 'late-revoke', 'unknown_after_commit', [1, 1, 1, 1]);
  await verify(t, 'lost-ack', 'unknown_after_commit', [1, 1, 1, 0]);
  await verify(t, 'wrong-ack', 'unknown_after_commit', [1, 1, 1, 1]);
});

test('the same injected error before vs after official atomic rename does not imply the same outcome', async t => {
  await verify(t, 'rename-before', 'write_failed', [1, 0, 0, 0]);
  await verify(t, 'rename-after', 'unknown_after_commit', [1, 0, 0, 0]);
});

test('process exits immediately after commit; cold restart sees no proof and cannot reissue', async t => {
  const d = demo(t);
  await d.run('crash');
  const before = d.disk();
  assert.equal(before.length, 2);
  assert.deepEqual(await d.run('status'), { source: 'unknown_after_commit', target: 'present_unverified', reason: null });
  assert.deepEqual(await d.run('retry'), { state: 'already_started' });
  before.forEach((file, i) => assert(file.equals(d.disk()[i])));
});
