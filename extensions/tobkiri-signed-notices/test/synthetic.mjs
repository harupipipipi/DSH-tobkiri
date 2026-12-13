// Synthetic second environment. No key import/export to disk: only the raw
// PUBLIC key leaves this closure; the private key stays in this process.
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';

export const sender = '11111111-2222-4333-8444-555555555555';
export const workspaceId = '99999999-9999-4999-8999-777777777777';
export const scope = { sessionId: 'test-A', workspaceId };
export const hash = value => createHash('sha256').update(value).digest('hex');

export function senderFixture() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const key = publicKey.export({ format: 'jwk' }).x;
  function enroll(receiver, workspace = workspaceId, generation = 1) {
    const root = ['tobkiri/notice-trust/v1', sender, receiver, workspace, generation, key];
    return { key, pin: hash(JSON.stringify(root)), sender };
  }
  function packet(receiver, workspace = workspaceId, overrides = {}) {
    const now = Date.now();
    const x = { tag: 'tobkiri/peer-notice/v1', from: sender, to: receiver, workspace,
      generation: 1, issued: now, expires: now + 240000, event: randomUUID(),
      nonce: randomBytes(16).toString('hex'), code: 'review', ...overrides };
    const body = Object.values(x);
    return JSON.stringify([body, sign(null, Buffer.from(JSON.stringify(body)), privateKey).toString('base64url')]);
  }
  return { enroll, packet };
}

export function context(directory, options = {}) {
  const { owner = true, remote = false, grants = true, archived = false } = options;
  const controller = new AbortController();
  const ctx = {
    profileContext: { name: 'fixture', dir: directory },
    invocation: { peer: { principal: { kind: owner ? 'owner' : 'visitor' }, signal: controller.signal },
      signal: controller.signal },
    connection: { allowsRemoteAuthorities: remote }, webServer: { host: '127.0.0.1' },
    remoteAccess: { allows: () => grants },
    workspaceRegistry: {
      get: id => id === workspaceId ? { id, sessionIds: ['test-A', 'test-B'], createdAt: 'synthetic' } : undefined,
      archivedSessionIds: archived ? [scope.sessionId] : [],
    },
  };
  return { ctx, cancel: () => controller.abort() };
}

// Appoint two separate disposable processes to preview the same signed
// test file and then attempt acceptance from the same ledger revision.
if (process.argv[2] === 'receipt-race' && process.send && process.cwd() === process.env.DSH_HOME &&
    /\/notice-[A-Za-z0-9]{6}$/.test(process.cwd())) {
  const { local } = await import('../lib/receipt.js');
  const { ctx } = context(process.cwd());
  process.once('message', request => {
    process.send(local(ctx, scope, { op: 'preview', ...request }).status);
    process.once('message', () => {
      process.send(local(ctx, scope, { op: 'accept', ...request, confirmed: true }).status);
      process.disconnect();
    });
  });
}
