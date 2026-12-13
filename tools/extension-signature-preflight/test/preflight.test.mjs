import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { link, readFile, readdir, symlink, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from '../lib/archive.mjs';
import { checkedWindow, preflight } from '../lib/check.mjs';
import { expectation, MAX_ARTIFACT, signedRelease, trust, windowCheck } from '../lib/policy.mjs';
import { sources } from '../lib/source.mjs';
import { archive, bytes, digest, identity, info, inputs, runtime, sample } from './fixture.mjs';

const bin = fileURLToPath(new URL('../verify.mjs', import.meta.url));
function noChange(report) {
  assert.equal(report.installed, false);
  assert.equal(report.enabled, false);
  assert.equal(report.approvalGranted, false);
  assert.equal(report.autoUpdate, false);
}
function rejected(report, reason) {
  assert.equal(report.status, 'rejected');
  assert.equal(report.reason, reason);
  assert.equal(report.publisher, undefined);
  noChange(report);
}
async function probe(t, options, reason, override) {
  const f = await inputs(t, sample(options));
  rejected(await preflight(f.argv(override)), reason);
}
function run(f, args, code) {
  const child = spawnSync(process.execPath, [bin, ...args], {
    env: { HOME: f.dir, DSH_HOME: f.dir }, cwd: f.dir, timeout: 10000, encoding: 'utf8',
  });
  assert.equal(child.error, undefined);
  assert.equal(child.status, code);
  assert.equal(child.stderr, '');
  assert.ok(!child.stdout.includes(f.dir));
  return JSON.parse(child.stdout);
}

// One fixed, test-only public vector. No private seed; its clock is fixed
// solely for this pure validity-window test, never by a CLI switch.
test('fixed Ed25519 vector: policy, manifest and exact inert archive', async () => {
  const fixed = expectation({ id: identity, from: '1.1.9', to: '1.2.0',
    pin: '1408f4fadb4a257b5670a97ebf4cddea9fbe3281764e97fb5bca457ec2859717' });
  const policy = bytes({ format: 'tobkiri-extension-trust/1', area: 'third-party', publisher: 'paper-lab',
    extension: identity, publicKey: '8wJKW51hUhrQSR8Q0X+FseTCWc8ZERKB85EpiG4gano=',
    notBefore: 1999999700, notAfter: 2000086400, revoked: false, withdrawn: [] });
  const document = bytes({ format: 'tobkiri-extension-update/1', area: 'third-party', publisher: 'paper-lab',
    extension: identity, version: '1.2.0', dsh: runtime,
    keyId: 'bbaf3e5eb70317f09f257097351c712adfc295a388c5e050e8ab184a9507ca2b',
    issuedAt: 1999999940, expiresAt: 2000003600, artifact: 'npm-tgz', bytes: 243,
    sha256: '496b8ce43dffec1deff6c2329a512ba200b5c96649931c82471538fdd5ae41d3' });
  const signature = Buffer.from('ALr3c3Y3ehFXWIRnG+aJQW+HiWLwt9B8AGKy2WLokmoA9nXEF2J2mvTt4X59V2qpoIXpU1z7yeHghcJBHdjaBQ==', 'base64');
  const artifact = Buffer.from('H4sIAAAAAAAAA+2TwU7DMAyGe+YpkM+t66Slh572FFymHbLUjECbhqRFQlXfHa0DDgOJSzWQlu/yW79l2Ur0O6Wf1YFzd1J8Cr1NVoaIqCrLRYnoXEnK6qtefCEqWSW3tPYhPzGGQfmELrLrHzKBVR1DDRunHPusVfv8ZTQ8ZFr5BlJ4ZR9Mb6EGgRIJUmB7MJYD1BM04RFqICyQMq9RwJyevAk6Zc0Dh+H+c16ksB9t0/Kx69Sgj6OY6943JuBi4FvXwjzPN3/9KtfDR+6/fcOaO37LP1Fxln9ZFncx/5dgu4thi0QikWvkHesg4JcADAAA', 'base64');
  const root = trust(policy, fixed);
  const offer = signedRelease(document, signature, root, fixed);
  windowCheck(root.policy, null, root.policy.notBefore);
  windowCheck(root.policy, null, root.policy.notAfter - 1);
  for (const checkedAt of [offer.issuedAt, 2000000000, offer.expiresAt - 1]) {
    assert.deepEqual(checkedWindow(root.policy, offer, checkedAt), {
      checkedAt, policyNotBefore: 1999999700, policyNotAfter: 2000086400,
      releaseIssuedAt: 1999999940, releaseExpiresAt: 2000003600,
    });
  }
  assert.throws(() => checkedWindow(root.policy, offer, offer.expiresAt), { code: 'release-time' });
  assert.throws(() => checkedWindow(root.policy, offer, root.policy.notAfter), { code: 'policy-time' });
  assert.equal(offer.bytes, artifact.length);
  assert.equal(offer.sha256, digest(artifact));
  await inspect(artifact, offer);
});

test('real CLI reports exact third-party facts; failed check leaves all bytes usable for recheck', async t => {
  const s = sample(), f = await inputs(t, s);
  const snapshot = async () => Promise.all((await readdir(f.dir)).sort().map(async name =>
    [name, digest(await readFile(join(f.dir, name)))]));
  const before = await snapshot();
  const report = run(f, f.argv(), 0);
  assert.equal(report.status, 'verified-local-only');
  assert.equal(report.publisher, 'paper-lab');
  assert.equal(report.area, 'third-party');
  assert.equal(report.extension, identity);
  assert.equal(report.from, '1.1.9');
  assert.equal(report.to, '1.2.0');
  assert.equal(report.declaredDsh, runtime);
  assert.equal(report.bytes, s.artifact.length);
  assert.equal(report.sha256, digest(s.artifact));
  assert.equal(report.policySha256, s.pin);
  assert.equal(report.keyId, JSON.parse(s.manifest).keyId);
  noChange(report);
  rejected(run(f, f.argv({ pin: '0'.repeat(64) }), 1), 'pin');
  rejected(run(f, f.argv({ to: '1.2.1' }), 1), 'identity');
  rejected(run(f, [...f.argv(), '--activate'], 2), 'usage');
  const again = run(f, f.argv(), 0);
  for (const r of [report, again]) {
    assert.ok(Number.isSafeInteger(r.checkedAt));
    assert.ok(r.policyNotBefore <= r.releaseIssuedAt && r.releaseIssuedAt <= r.checkedAt &&
      r.checkedAt < r.releaseExpiresAt && r.releaseExpiresAt <= r.policyNotAfter);
    assert.match(r.message, /圧縮物全体/);
    assert.match(r.message, /from は指定値/);
    assert.match(r.message, /鍵の持ち主.*鮮度.*導入状態.*未確認/);
  }
  assert.deepEqual(again, { ...report, checkedAt: again.checkedAt });
  assert.deepEqual(await snapshot(), before);
});

test('official, desktop and unrelated publishers cannot borrow an owner policy', async t => {
  const f = await inputs(t);
  for (const id of ['@deepseek-ai/example', '@deep-seek-lab/quiet', '@dsh/agent', 'dsh-desktop-signal',
    '@paper-lab/dsh-desktop-signal', '@paper-lab/defaultspack', '@official/generic', 'quiet-card']) {
    rejected(await preflight(f.argv({ id })), 'area');
  }
  for (const id of ['@other/quiet-card', '@paper-lab/second']) {
    rejected(await preflight(f.argv({ id })), 'identity');
  }
  await probe(t, { trust: { area: 'official' } }, 'area');
  await probe(t, { offer: { area: 'official' } }, 'area');
  await probe(t, { offer: { publisher: 'someone-else' } }, 'identity');
  await probe(t, { offer: { extension: '@paper-lab/different' } }, 'identity');
  await probe(t, { trust: { publisher: 'other' } }, 'identity');
  await probe(t, { offer: { version: '1.2.2' } }, 'identity');
});

test('unknown key, wrong signer, changed purpose and changed signature fail before reading the archive', async t => {
  await probe(t, { trust: { publicKey: 'not-a-public-key' } }, 'key');
  await probe(t, { trust: { publicKey: Buffer.alloc(32).toString('base64') } }, 'key');
  await probe(t, { offer: { keyId: 'a'.repeat(64) } }, 'key');
  const missing = { bundle: 'does-not-exist.tgz' };
  await probe(t, { unrelatedSigner: true }, 'signature', missing);
  await probe(t, { otherDomain: true }, 'signature', missing);
  const s = sample();
  s.signature[0] ^= 1;
  const f = await inputs(t, s);
  rejected(run(f, f.argv(missing), 1), 'signature');
});

test('one-byte changes to policy, signed metadata and compressed artifact fail independently', async t => {
  const a = sample();
  a.policy[8] ^= 1;
  rejected(await preflight((await inputs(t, a)).argv()), 'pin');
  const b = sample();
  const altered = JSON.parse(b.manifest);
  altered.expiresAt--;
  b.manifest = bytes(altered);
  rejected(await preflight((await inputs(t, b)).argv()), 'signature');
  const c = sample();
  c.artifact[12] ^= 1;
  const f = await inputs(t, c);
  rejected(run(f, f.argv(), 1), 'checksum');
  await probe(t, { offer: { bytes: 1 } }, 'size');
});

test('expired, not-yet-valid, overlong, revoked and withdrawn offers are not accepted', async t => {
  const now = Math.floor(Date.now() / 1000);
  await probe(t, { trust: { revoked: true } }, 'revoked');
  await probe(t, { trust: { withdrawn: ['1.2.0'] } }, 'withdrawn');
  await probe(t, { trust: { notAfter: now - 1 } }, 'policy-time');
  await probe(t, { trust: { notBefore: now + 500 } }, 'policy-time');
  await probe(t, { trust: { notAfter: now + 31 * 86400 } }, 'policy-time');
  await probe(t, { offer: { expiresAt: now - 1 } }, 'release-time');
  await probe(t, { offer: { issuedAt: now + 500 } }, 'release-time');
  await probe(t, { offer: { issuedAt: now - 350 } }, 'release-time');
  await probe(t, { offer: { expiresAt: now + 90000 } }, 'release-time');
  await probe(t, { trust: { notAfter: now + 9 * 86400 }, offer: { expiresAt: now + 8 * 86400 } }, 'release-time');
});

test('canonical manifests only; even signed duplicate keys, extra fields and noncanonical representations fail', async t => {
  for (const encode of [
    m => Buffer.from(JSON.stringify(m)),
    m => Buffer.from(JSON.stringify(m, null, 2) + '\n'),
    m => Buffer.from('{"area":"third-party",' + JSON.stringify(m).slice(1) + '\n'),
    m => bytes(Object.fromEntries(Object.entries(m).reverse())),
    m => bytes({ ...m, grants: ['unused'] }),
    m => Buffer.from(JSON.stringify(m).replace('publisher', '\\u0070ublisher') + '\n'),
  ]) await probe(t, { encode }, 'format');
  await probe(t, { trust: { ignored: 'field' } }, 'format');
  await probe(t, { offer: { bytes: MAX_ARTIFACT + 1 } }, 'declaration');
  await probe(t, { offer: { sha256: 'not-a-digest' } }, 'declaration');
  await probe(t, { offer: { dsh: '*' } }, 'compatibility');
});

test('requested update must be one exact, strictly newer stable release', async t => {
  const f = await inputs(t);
  for (const from of ['1.2.0', '1.2.1', '1.10.0', '2.0.0', '0.0.1-rc', '*', '01.1.0', '1.2']) {
    rejected(await preflight(f.argv({ from })), 'version');
  }
  for (const to of ['latest', '^1.2.0', 'v1.2.0', '1.2.0+build', '1.2.0-rc.1']) {
    rejected(await preflight(f.argv({ to })), 'version');
  }
  const duplicate = f.argv();
  duplicate[duplicate.indexOf('--bundle')] = '--signature';
  rejected(await preflight(duplicate), 'usage');
});

test('signed outer metadata never overrides internal package identity, runtime or patch declaration', async t => {
  for (const [field, reason] of [
    [{ name: '@paper-lab/other' }, 'identity'], [{ name: '@deepseek-ai/other' }, 'identity'],
    [{ version: '0.9.0' }, 'identity'], [{ engines: { dsh: '^0.2.0' } }, 'compatibility'],
    [{ dsh: { manifestVersion: 2 } }, 'compatibility'],
    [{ dsh: { manifestVersion: 1, bundle: { patch: ['multiple'] } } }, 'package'],
  ]) await probe(t, { artifact: archive({ ...info, ...field }) }, reason);
  await probe(t, { artifact: archive(info, [], false) }, 'package');
  await probe(t, { artifact: archive(Buffer.from('{"name":"first",' + JSON.stringify(info).slice(1))) }, 'package');
  await probe(t, { artifact: archive(Buffer.alloc(32769)) }, 'package');
});

test('bounded reader rejects bad archives, repeated names and excessive member counts/expanded size', async t => {
  await probe(t, { artifact: Buffer.from('not-a-gzip') }, 'archive');
  await probe(t, { artifact: archive(info, [['package/package.json', bytes(info)]]) }, 'archive');
  await probe(t, { artifact: archive(info, [['package/PACKAGE.json', bytes(info)]]) }, 'archive');
  await probe(t, { artifact: archive(info, Array.from({ length: 255 }, (_, i) =>
    ['package/item' + i, Buffer.alloc(1)])) }, 'archive');
  await probe(t, { artifact: archive(info, [['package/padding', Buffer.alloc(8 * 1024 * 1024)]]) }, 'archive');
});

test('reject oversized, missing or linked files and report only stable reason codes', async t => {
  const f = await inputs(t);
  rejected(run(f, f.argv({ bundle: join(f.dir, 'absent.tgz') }), 1), 'source');
  rejected(await preflight(f.argv({ policy: 'https://invalid.invalid/owner.policy.json' })), 'source');
  rejected(await preflight(f.argv({ policy: 'wrong-format.txt' })), 'source');
  const alias = join(f.dir, 'alias.tgz');
  await symlink(f.args.bundle, alias);
  rejected(await preflight(f.argv({ bundle: alias })), 'source');
  const parent = join(f.dir, 'alias-root');
  await symlink(f.dir, parent, 'dir');
  rejected(await preflight(f.argv({ bundle: join(parent, 'package.tgz') })), 'source');
  await link(f.args.bundle, join(f.dir, 'second.tgz'));
  rejected(await preflight(f.argv()), 'source');
  for (const [option, length] of [['policy', 4097], ['manifest', 2049], ['signature', 65],
    ['bundle', MAX_ARTIFACT + 1]]) {
    const g = await inputs(t);
    await truncate(g.args[option], length);
    rejected(await preflight(g.argv()), 'size');
  }
});

test('cancellation before and during input never accepts the candidate; changed snapshots invalidate a check', async t => {
  const f = await inputs(t);
  const before = await preflight(f.argv(), AbortSignal.abort());
  assert.equal(before.status, 'cancelled');
  noChange(before);
  const cancel = new AbortController();
  const next = preflight(f.argv(), cancel.signal);
  cancel.abort();
  const cancelled = await next;
  assert.equal(cancelled.status, 'cancelled');
  noChange(cancelled);
  const io = sources();
  await io.read(f.args.policy, '.policy.json', 4096);
  await writeFile(f.args.policy, Buffer.from('new synthetic policy'));
  await assert.rejects(io.statAgain(), { code: 'changed' });
});
