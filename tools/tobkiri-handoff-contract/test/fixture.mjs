// Test-only. The only admissible payload is this invalid, fixed marker.
// No key/credential import, protocol listener, provider lookup or caller-supplied plaintext.
import {
  createCipheriv, createDecipheriv, createHash, diffieHellman, generateKeyPairSync,
  hkdfSync, randomBytes, randomUUID, sign, verify,
} from 'node:crypto';

export const marker = 'NOT A CREDENTIAL :: public inert test fixture 106';
const bytes = value => Buffer.from(JSON.stringify(value));
const hash = value => createHash('sha256').update(value).digest('hex');
const flip = text => (text[0] === 'A' ? 'B' : 'A') + text.slice(1);

function identity() {
  const signing = generateKeyPairSync('ed25519');
  const box = generateKeyPairSync('x25519');
  const publicId = hash(Buffer.concat([signing, box].map(pair =>
    pair.publicKey.export({ format: 'der', type: 'spki' }))));
  return { publicId, signing, box };
}

function exchange(self, other, context) {
  const shared = diffieHellman({ privateKey: self.box.privateKey, publicKey: other.box.publicKey });
  try {
    return Buffer.from(hkdfSync('sha256', shared, Buffer.from(hash(context), 'hex'), 'fixture-106/wire/v1', 32));
  } finally {
    shared.fill(0);
  }
}

function seal(key, aad, plain) {
  const iv = randomBytes(12);
  const aes = createCipheriv('aes-256-gcm', key, iv);
  aes.setAAD(aad);
  const body = Buffer.concat([aes.update(plain), aes.final()]);
  return [iv, body, aes.getAuthTag()].map(b => b.toString('base64url'));
}

function open(key, aad, record) {
  const [iv, body, tag] = record.map(s => Buffer.from(s, 'base64url'));
  if (tag.length !== 16 || iv.length !== 12) throw Error();
  const aes = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  aes.setAAD(aad);
  aes.setAuthTag(tag);
  return Buffer.concat([aes.update(body), aes.final()]);
}

// Two disposable roles. Public keys are pinned in this test, not received from a browser.
export function fixture(value) {
  if (value !== marker) throw Error();
  const source = identity(), target = identity();
  const localKey = randomBytes(32);
  const review = Object.freeze({
    purpose: 'fixture-106/receive/v1', device: 'fixture-B', provider: 'demo-provider', account: 'demo-account',
    source: source.publicId, target: target.publicId, generation: 1, expiresAt: 30_000,
    id: randomUUID(), challenge: randomUUID(),
  });
  const header = bytes(Object.entries(review));
  const digest = hash(header);
  const claim = bytes(['claim', digest]);
  const disk = bytes(['fixture-106/local/v1', digest]);
  const plain = bytes([digest, marker]);
  let released = false;

  return {
    review, digest,
    issue(confirmation, fault) {
      if (released || !bytes(confirmation).equals(bytes(review))) return null;
      const claimant = fault === 'wrong-claimant' ? source : target;
      const signature = sign(null, fault === 'wrong-challenge' ? bytes(['claim', 'different']) : claim,
        claimant.signing.privateKey);
      if (!verify(null, claim, target.signing.publicKey, signature)) return null;
      released = true;
      const key = exchange(source, target, header);
      try {
        const payload = fault === 'inner-binding' ? bytes(['other', marker]) : plain;
        const packet = seal(key, header, payload);
        const signed = bytes(['offer', digest, packet]);
        const issuer = fault === 'wrong-issuer' ? target : source;
        const proof = sign(null, signed, issuer.signing.privateKey);
        if (fault === 'tamper') packet[1] = flip(packet[1]);
        return { packet, proof };
      } finally { key.fill(0); }
    },

    receive({ packet, proof }, fault) {
      if (!verify(null, bytes(['offer', digest, packet]), source.signing.publicKey, proof)) return null;
      const device = fault === 'wrong-device' ? source : target;
      const key = exchange(device, source, header);
      try {
        const aad = fault === 'wrong-aad' ? bytes([digest, 'other']) : header;
        const decoded = open(key, aad, packet);
        try {
          if (!decoded.equals(plain)) return null;
          // Do not persist the transfer packet. Seal again under a separate local key.
          return { kind: 'grant', payload: [digest, ...seal(localKey, disk, decoded)] };
        } finally { decoded.fill(0); }
      } catch { return null; } finally { key.fill(0); }
    },

    // Only the independent read-back path calls this. An acknowledgment
    // binds the exact request and packet, not just a boolean "saved".
    receipt(reopened, offer, fault) {
      if (reopened?.kind !== 'grant' || !Array.isArray(reopened.payload)
        || reopened.payload.length !== 4 || reopened.payload[0] !== digest) return null;
      try {
        const decoded = open(localKey, disk, reopened.payload.slice(1));
        try {
          if (!decoded.equals(plain)) return null;
        } finally { decoded.fill(0); }
        const body = bytes(['received', digest, hash(bytes(offer.packet))]);
        return sign(null, fault === 'wrong-ack' ? claim : body, target.signing.privateKey);
      } catch { return null; }
    },

    verifyReceipt(signature, offer) {
      return verify(null, bytes(['received', digest, hash(bytes(offer.packet))]),
        target.signing.publicKey, signature);
    },

    dispose() { localKey.fill(0); plain.fill(0); },
  };
}
