// Test-only. Every byte comes from inert synthetic data below. Test keys are
// generated in this process, never imported, exported as private data or saved.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

export const runtime = '0.3.0-rc.1';
export const identity = '@paper-lab/quiet-card';
export const digest = data => createHash('sha256').update(data).digest('hex');
export const bytes = value => Buffer.from(JSON.stringify(value) + '\n');
export const info = {
  name: identity, version: '1.2.0', engines: { dsh: runtime },
  dsh: { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' } },
};

// A minimal, dependency-free, data-only USTAR test package. There are no
// executables, scripts or links, and the patch declares no operations.
export function archive(pkg = info, extra = [], patch = true) {
  const contents = [
    ['package/package.json', Buffer.isBuffer(pkg) ? pkg : bytes(pkg)],
    ...(patch ? [['package/cordis.patch.yml', Buffer.from('[]\n')]] : []),
    ...extra,
  ];
  const blocks = [];
  for (const [path, body] of contents) {
    const header = Buffer.alloc(512);
    header.write(path);
    header.write('0000644\0', 100);
    header.write('0000000\0', 108);
    header.write('0000000\0', 116);
    header.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
    header.write('00000000000\0', 136);
    header.fill(32, 148, 156);
    header[156] = 48;
    header.write('ustar\0' + '00', 257);
    const sum = header.reduce((n, x) => n + x, 0);
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(header, body, Buffer.alloc((512 - body.length % 512) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

export function sample({
  now = Math.floor(Date.now() / 1000), artifact = archive(), trust = {}, offer = {},
  encode = bytes, unrelatedSigner = false, otherDomain = false,
} = {}) {
  const pair = generateKeyPairSync('ed25519');
  const raw = Buffer.from(pair.publicKey.export({ format: 'jwk' }).x, 'base64url');
  const policy = bytes({
    format: 'tobkiri-extension-trust/1', area: 'third-party', publisher: 'paper-lab',
    extension: identity, publicKey: raw.toString('base64'), notBefore: now - 300, notAfter: now + 86400,
    revoked: false, withdrawn: [], ...trust,
  });
  const manifest = encode({
    format: 'tobkiri-extension-update/1', area: 'third-party', publisher: 'paper-lab',
    extension: identity, version: '1.2.0', dsh: runtime, keyId: digest(raw),
    issuedAt: now - 60, expiresAt: now + 3600, artifact: 'npm-tgz',
    bytes: artifact.length, sha256: digest(artifact), ...offer,
  });
  const payload = Buffer.concat([
    Buffer.from(otherDomain ? 'fixture-different-purpose\0' : 'DSH-tobkiri/extension-preflight/v1\0'),
    manifest,
  ]);
  const signature = sign(null, payload, unrelatedSigner ? generateKeyPairSync('ed25519').privateKey : pair.privateKey);
  return { policy, manifest, signature, artifact, pin: digest(policy) };
}

export async function inputs(t, selected = sample()) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'signature-fix-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { policy, manifest, signature, artifact, pin } = selected;
  const files = { policy: 'owner.policy.json', manifest: 'package.release.json',
    signature: 'package.sig', bundle: 'package.tgz' };
  const args = { id: identity, from: '1.1.9', to: '1.2.0', pin };
  for (const [option, name] of Object.entries(files)) {
    args[option] = join(dir, name);
    await writeFile(args[option], { policy, manifest, signature, bundle: artifact }[option], { flag: 'wx' });
  }
  const argv = (changes = {}) => Object.entries({ ...args, ...changes }).flatMap(([k, v]) => ['--' + k, v]);
  return { dir, args, argv };
}
