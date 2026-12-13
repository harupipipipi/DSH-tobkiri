import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto';
import rules from './client.cjs';
import { transaction } from './journal.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const canonical = data => hash(JSON.stringify(data));
const previewByPeer = new WeakMap();
const unavailable = { status: 'unavailable', view: null, preview: null };
const blocked = () => { throw Error('Unavailable'); };

function target(ctx, scope) {
  const { sessionId, workspaceId } = scope;
  const { peer, signal } = ctx.invocation;
  if (!['127.0.0.1', '::1'].includes(ctx.webServer.host) || ctx.connection.allowsRemoteAuthorities !== false ||
    peer.principal?.kind !== 'owner' || peer.signal.aborted || signal.aborted ||
    !ctx.remoteAccess.allows({ kind: 'workspace', id: workspaceId }) ||
    !ctx.remoteAccess.allows({ kind: 'session', id: sessionId })) blocked();
  const ws = ctx.workspaceRegistry.get(workspaceId), profile = ctx.profileContext;
  if (ws?.id !== workspaceId || !ws.sessionIds.includes(sessionId) ||
    ctx.workspaceRegistry.archivedSessionIds.includes(sessionId) || !ws.createdAt || !profile.name) blocked();
  const lane = canonical(['tobkiri/notice-scope/v1', profile.name, profile.dir, workspaceId, ws.createdAt]);
  return { directory: profile.dir, workspace: workspaceId, lane, peer: peer.signal };
}

function ed25519(x) {
  if (!rules.key(x)) return null;
  const raw = Buffer.from(x, 'base64url');
  if (raw.length !== 32 || raw.toString('base64url') !== x || raw.subarray(1).every(b => b === 0)) return null;
  return createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x } });
}

function trusted(state, workspace) {
  const { sender, receiver, generation, key, pin } = state;
  return rules.uuid(sender) && sender !== receiver && rules.digest(pin) &&
    pin === canonical(['tobkiri/notice-trust/v1', sender, receiver, workspace, generation, key]) && ed25519(key);
}

function valid(state, location) {
  if (!state || state.lane !== location.lane || !rules.uuid(state.receiver) ||
    !rules.positive(state.generation) || !rules.time(state.changed) ||
    !Array.isArray(state.history) || state.history.length > 512) return false;
  if (state.pin === null) {
    if (state.key !== null || !(state.sender === null || rules.uuid(state.sender))) return false;
  } else if (!trusted(state, location.workspace)) return false;
  const events = new Set(), nonces = new Set();
  for (const row of state.history) {
    if (!rules.digest(row.event) || !rules.digest(row.nonce) || !rules.digest(row.digest) ||
      !rules.kind(row.code) || !rules.time(row.at) || !rules.positive(row.generation) ||
      row.generation > state.generation || events.has(row.event) || nonces.has(row.nonce)) return false;
    events.add(row.event);
    nonces.add(row.nonce);
  }
  return true;
}

function view(state) {
  const { receiver, sender, generation, pin, history } = state;
  return { version: canonical(state), receiver, sender, generation, pin,
    total: history.length, latest: history.slice(-5).reverse().map(({ at, code, digest, generation }) =>
      ({ at, code, digest, generation })) };
}

function checkEnvelope(raw, state, workspace) {
  const value = rules.unpack(raw);
  if (!value || !state.pin || value.workspace !== workspace || value.generation !== state.generation ||
    value.from !== state.sender || value.to !== state.receiver || value.issued < state.changed) return null;
  const signed = Buffer.from(value.signature, 'base64url');
  if (signed.length !== 64 || signed.toString('base64url') !== value.signature ||
    !verify(null, Buffer.from(JSON.stringify(value.body)), trusted(state, workspace), signed)) return null;
  return value;
}

function operation(ctx, scope, request, location, current) {
  const { workspace, lane, peer } = location;
  const now = Date.now();
  const state = current ?? { lane, receiver: randomUUID(), sender: null, key: null, pin: null,
    generation: 1, changed: now, history: [] };
  if (!valid(state, location)) blocked();
  let window;
  const checkCurrent = () => {
    const actual = target(ctx, scope);
    if (actual.lane !== lane || actual.peer !== peer) blocked();
    if (window && !window(Date.now())) blocked();
  };
  const finish = (status, save = false, preview = null) => {
    const result = { status, view: view(state), preview };
    if (!rules.result(result) || (save && !valid(state, location))) blocked();
    return { result, save: save ? state : null, checkCurrent };
  };
  checkCurrent();
  const { op, version, raw } = request;
  if (op === 'inspect') return finish('current');
  if (op === 'initialize') return current ? finish('changed') : finish('prepared', true);
  if (version !== canonical(state)) return finish('changed');
  if (op === 'revoke') {
    if (!state.pin) return finish('refused');
    state.key = state.pin = null;
    state.generation++;
    state.changed = Math.max(now, state.changed);
    return finish('revoked', true);
  }
  if (now < state.changed || now < (state.history.at(-1)?.at ?? 0)) return finish('refused');
  if (op === 'enroll') {
    const { sender, key, pin } = request;
    if (state.pin || (state.sender !== null && state.sender !== sender) ||
      !trusted({ ...state, key, pin, sender }, workspace)) return finish('refused');
    Object.assign(state, { sender, key, pin, changed: now });
    return finish('enabled', true);
  }
  const envelope = checkEnvelope(raw, state, workspace);
  if (!envelope || now < envelope.issued || now >= envelope.expires) return finish('refused');
  const { code, issued, expires, generation } = envelope;
  const digest = hash(raw), event = hash(envelope.event), nonce = hash(envelope.nonce);
  const prior = state.history.find(row => row.event === event || row.nonce === nonce);
  if (prior) return finish(prior.digest === digest ? 'recorded' : 'refused');
  if (state.history.length >= 512) return finish('full');
  const intent = canonical([lane, scope.sessionId, version, digest]);
  window = time => time >= issued && time < expires;
  if (op === 'preview') {
    previewByPeer.set(peer, intent);
    return finish('verified', false, { code, at: expires, generation, digest });
  }
  const matches = previewByPeer.get(peer) === intent;
  previewByPeer.delete(peer);
  if (op !== 'accept' || !matches) return finish('refused');
  state.history.push({ event, nonce, digest, generation, code, at: now });
  return finish('received', true);
}

// All authorization and transaction checks are synchronous and bounded.
// The only mutation is this extension's own local receipt / trust ledger.
export function local(ctx, scope, request) {
  try {
    if (!rules.scope(scope) || !rules.request(request)) return unavailable;
    const location = target(ctx, scope);
    if (request.op !== 'accept') previewByPeer.delete(location.peer);
    return transaction(location, request.op, current => operation(ctx, scope, request, location, current));
  } catch { return unavailable; }
}
