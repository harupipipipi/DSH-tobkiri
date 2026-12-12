import { randomBytes, webcrypto } from 'node:crypto';
import { credentialKey } from '@deepseek-ai/dsh-credentials';

export const address = credentialKey('tobkiri-oauth', 'primary');
const domain = 'tobkiri:oauth:v1:aes-256-gcm';
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const exact = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype
  && Reflect.ownKeys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
const bounded = value => typeof value === 'string' && /^[\x21-\x7e]{1,4096}$/.test(value);

export class VaultError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
export function check(ok, code) { if (!ok) throw new VaultError(code); }
export function fixed(source) {
  const { backendId, slotId, vaultId, acquire } = source ?? {};
  check([backendId, slotId, vaultId].every(uuid) && typeof acquire === 'function', 'INVALID_BINDING');
  const ids = Object.freeze({ backendId, slotId, vaultId });
  return Object.freeze({ ids, async key() {
    let key;
    try { key = await acquire(ids); } catch { /* Never propagate a backend error or try another source. */ }
    check(key instanceof CryptoKey && key.type === 'secret' && !key.extractable
      && key.algorithm.name === 'AES-GCM' && key.algorithm.length === 256
      && key.usages.length === 2 && key.usages.includes('encrypt') && key.usages.includes('decrypt'), 'KEY_UNAVAILABLE');
    return key;
  } });
}

// Only the dedicated four-field grant. Never truncate unknown provider
// fields, partial records, refresh responses, or ambient API-key records.
export function grant(record) {
  const value = record?.payload;
  check(exact(record, ['kind', 'payload']) && record.kind === 'grant'
    && exact(value, ['type', 'access', 'refresh', 'expires']), 'UNSUPPORTED_GRANT');
  const { type, access, refresh, expires } = value;
  check(type === 'oauth' && bounded(access) && bounded(refresh)
    && Number.isSafeInteger(expires) && expires > 0, 'UNSUPPORTED_GRANT');
  return { kind: 'grant', payload: { type, access, refresh, expires } };
}

function prefix({ vaultId, backendId, slotId }) {
  return [domain, address, vaultId, backendId, slotId];
}
function params(header, iv) {
  return { name: 'AES-GCM', iv, tagLength: 128, additionalData: Buffer.from(JSON.stringify(header)) };
}
function encode(header, body) {
  return Buffer.from(JSON.stringify([header, Buffer.from(body).toString('base64url')]) + '\n');
}
function decode(text) {
  check(typeof text === 'string' && /^[0-9a-zA-Z_-]+$/.test(text), 'UNKNOWN_FORMAT');
  const data = Buffer.from(text, 'base64url');
  check(data.toString('base64url') === text, 'UNKNOWN_FORMAT');
  return data;
}

export async function seal(binding, revision, record) {
  check(Number.isSafeInteger(revision) && revision >= 0, 'REVISION_LIMIT');
  const key = await binding.key();
  const iv = randomBytes(12);
  const header = [...prefix(binding.ids), revision, iv.toString('base64url')];
  const plain = Buffer.from(JSON.stringify(record === null ? null : grant(record)));
  try {
    const result = await webcrypto.subtle.encrypt(params(header, iv), key, plain);
    return encode(header, result);
  } catch { throw new VaultError('SEAL_FAILED'); }
  finally { plain.fill(0); }
}

export async function unseal(binding, bytes) {
  let doc;
  try { doc = JSON.parse(bytes.toString('utf8')); } catch { /* Uniform rejection, not an import. */ }
  check(Array.isArray(doc) && doc.length === 2 && Array.isArray(doc[0]) && doc[0].length === 7, 'UNKNOWN_FORMAT');
  const [header, encoded] = doc;
  check(header[0] === domain && header[1] === address, 'UNKNOWN_FORMAT');
  // Compare to the independent owner pin before any key request. Never
  // derive a backend identifier, path or key locator from unchecked bytes.
  check(prefix(binding.ids).every((item, i) => item === header[i]), 'BINDING_MISMATCH');
  const revision = header[5], iv = decode(header[6]), cipher = decode(encoded);
  check(iv.length === 12 && cipher.length >= 16 && Number.isSafeInteger(revision)
    && revision >= 0 && encode(header, cipher).equals(bytes), 'UNKNOWN_FORMAT');
  const key = await binding.key();
  let plain;
  try {
    plain = Buffer.from(await webcrypto.subtle.decrypt(params(header, iv), key, cipher));
    const decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain));
    return { revision, record: decoded === null ? null : grant(decoded) };
  } catch { throw new VaultError('UNREADABLE'); }
  finally { plain?.fill(0); }
}
