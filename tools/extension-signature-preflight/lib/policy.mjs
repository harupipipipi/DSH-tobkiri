import { createHash, createPublicKey, verify } from 'node:crypto';

export const RUNTIME = '0.3.0-rc.1';
export const MAX_ARTIFACT = 4 * 1024 * 1024;
const DAY = 86400;
const AREA = 'third-party';
const DOMAIN = Buffer.from('DSH-tobkiri/extension-preflight/v1\0', 'ascii');
// RFC 8410 Ed25519 SubjectPublicKeyInfo prefix, followed by exactly 32 raw bytes.
const SPKI = Buffer.from('302a300506032b6570032100', 'hex');

export class Refusal extends Error {
  constructor(code) { super(code); this.code = code; }
}
export function check(ok, code) { if (!ok) throw new Refusal(code); }
export function active(signal) { check(!signal?.aborted, 'cancelled'); }
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const instant = n => Number.isSafeInteger(n) && n > 0;
const release = s => typeof s === 'string' && s.length <= 26 &&
  /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(s);

function newer(next, previous) {
  const parts = previous.split('.').map(Number);
  for (const [i, n] of next.split('.').map(Number).entries()) if (n !== parts[i]) return n > parts[i];
  return false;
}

export function expectation({ id, from, to, pin }) {
  // Only scoped, independently pinned third-party packages. This tool has
  // no official trust root, no fallback trust store and no profile lookup.
  const match = typeof id === 'string' && id.length <= 120 &&
    /^@([a-z0-9]+(?:-[a-z0-9]+)*)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(id);
  check(match && match[1].length <= 39 && match[2].length <= 80 &&
    !/^(?:deepseek|dsh|tobkiri|official|system|core)/.test(match[1].replaceAll('-', '')) &&
    !/^(?:dsh-desktop|defaultspack|deepseek|official|desktop|core)(?:$|-)/.test(match[2]), 'area');
  check(release(from) && release(to) && newer(to, from), 'version');
  check(digest(pin), 'pin');
  return { id, publisher: match[1], from, to, pin };
}

const policyFields = ['format', 'area', 'publisher', 'extension', 'publicKey', 'notBefore',
  'notAfter', 'revoked', 'withdrawn'];
const manifestFields = ['format', 'area', 'publisher', 'extension', 'version', 'dsh', 'keyId',
  'issuedAt', 'expiresAt', 'artifact', 'bytes', 'sha256'];

// Exact UTF-8 bytes, fixed field order, no ignored properties or alternate
// representations. Byte comparison also catches duplicate (even escaped) keys.
function decode(raw, fields) {
  try {
    const item = JSON.parse(raw.toString('utf8'));
    check(item && typeof item === 'object' && !Array.isArray(item) &&
      fields.length === Object.keys(item).length && fields.every(k => Object.hasOwn(item, k)), 'format');
    const ordered = Object.fromEntries(fields.map(k => [k, item[k]]));
    check(Buffer.from(JSON.stringify(ordered) + '\n').equals(raw), 'format');
    return ordered;
  } catch { throw new Refusal('format'); }
}

function keyBytes(s) {
  check(typeof s === 'string' && s.length === 44, 'key');
  const raw = Buffer.from(s, 'base64');
  check(raw.length === 32 && raw.toString('base64') === s && !raw.equals(Buffer.alloc(32)) &&
    !raw.equals(Buffer.from([1, ...Array(31).fill(0)])), 'key');
  return raw;
}

export function trust(bytes, target) {
  // Pin the ENTIRE independent policy, not a fingerprint carried in the offer.
  check(hash(bytes) === target.pin, 'pin');
  const p = decode(bytes, policyFields);
  check(p.format === 'tobkiri-extension-trust/1' && p.area === AREA, 'area');
  check(p.publisher === target.publisher && p.extension === target.id, 'identity');
  check(instant(p.notBefore) && instant(p.notAfter) && p.notBefore < p.notAfter &&
    p.notAfter - p.notBefore <= 30 * DAY, 'policy-time');
  check(typeof p.revoked === 'boolean' && Array.isArray(p.withdrawn) && p.withdrawn.length <= 64 &&
    p.withdrawn.every(release) && new Set(p.withdrawn).size === p.withdrawn.length, 'format');
  check(!p.revoked, 'revoked');
  check(!p.withdrawn.includes(target.to), 'withdrawn');
  const key = keyBytes(p.publicKey);
  return { policy: p, key, keyId: hash(key) };
}

export function windowCheck(policy, manifest, now) {
  check(instant(now) && policy.notBefore <= now && now < policy.notAfter, 'policy-time');
  if (!manifest) return;
  check(instant(manifest.issuedAt) && instant(manifest.expiresAt) &&
    policy.notBefore <= manifest.issuedAt && manifest.issuedAt <= now && now < manifest.expiresAt &&
    manifest.expiresAt <= policy.notAfter && manifest.expiresAt - manifest.issuedAt <= 7 * DAY,
  'release-time');
}

export function signedRelease(bytes, signature, root, target) {
  const m = decode(bytes, manifestFields);
  check(m.format === 'tobkiri-extension-update/1' && m.area === AREA && m.artifact === 'npm-tgz', 'area');
  check(m.publisher === target.publisher && m.extension === target.id && m.version === target.to, 'identity');
  check(m.dsh === RUNTIME, 'compatibility');
  check(m.keyId === root.keyId, 'key');
  check(Number.isSafeInteger(m.bytes) && m.bytes > 0 && m.bytes <= MAX_ARTIFACT &&
    digest(m.sha256), 'declaration');
  check(signature.length === 64, 'signature');
  try {
    const key = createPublicKey({ key: Buffer.concat([SPKI, root.key]), type: 'spki', format: 'der' });
    check(key.asymmetricKeyType === 'ed25519' &&
      verify(null, Buffer.concat([DOMAIN, bytes]), key, signature), 'signature');
  } catch { throw new Refusal('signature'); }
  return m;
}
