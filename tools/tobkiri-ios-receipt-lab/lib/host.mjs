import { randomUUID } from 'node:crypto';
import { Context } from '@deepseek-ai/cordis';
import DeviceHub from '@deepseek-ai/dsh-device-hub';
import Approval from '@deepseek-ai/dsh-user-approval';
import { checkSessionLog } from '@deepseek-ai/dsh-session';
import { ArraySessionData, SessionDataService } from '@deepseek-ai/dsh-session-data';
import SessionStore from '@deepseek-ai/dsh-session-store';
import Projections from '@deepseek-ai/dsh-session-projection';
import { action, prepare } from './receipt.mjs';

// Fake IOSActionHost. Only explicit fixture registration makes parity available.
// The injected Peer is NOT a production admission mechanism.
function phone(hub, id) {
  const received = new Set();
  let peer, connection, status = 'ready', registered = false, generation = 0;

  function disconnect() {
    registered = false;
    connection?.abort();
  }
  function connect() {
    disconnect();
    connection = new AbortController();
    peer = Object.freeze({ id: randomUUID(), signal: connection.signal });
    hub.bind(peer, { id, kind: 'phone', platform: 'ios', secure: false });
    generation++;
  }
  connect();

  const controls = Object.freeze({
    get handoffs() { return received.size; },
    get peer() { return peer; },
    get status() { return status; },
    get generation() { return generation; },
    get registered() { return registered; },
    connect, disconnect,
    register() {
      if (status !== 'ready' || hub.lookup(peer)?.id !== id) return false;
      registered = true;
      generation++;
      return true;
    },
    revoke() { registered = false; generation++; },
    setStatus(next) {
      if (!['ready', 'locked', 'offline', 'background', 'denied'].includes(next)) throw new TypeError();
      if (status !== next) generation++;
      status = next;
    },
  });

  function receive(header) {
    if (!registered || status !== 'ready' || generation !== header.generation
      || hub.lookup(peer)?.id !== id || peer.id !== header.peerId || header.device !== id
      || header.action !== action || received.has(header.requestId)) return null;
    received.add(header.requestId);
    // Returning the callback builder is a handoff, never a success signal.
    return outcome => {
      if (!['completed', 'cancelled', 'failed'].includes(outcome)) throw new TypeError();
      const value = outcome === 'completed' ? (header.digit % 2 === 0 ? 'even' : 'odd') : null;
      return Object.freeze({ ...header, outcome, value });
    };
  }
  return { controls, receive };
}

// A separate Cordis Host with an array-backed synthetic turn. No DSH profile,
// existing session, device directory, credentials, Agent loop or Web listener.
export async function lab({ answer, policy = 'ask' } = {}) {
  const ctx = new Context();
  ctx.provide('connection', { browserPeer: { id: randomUUID() } });
  for (const plugin of [SessionDataService, SessionStore, Projections, DeviceHub]) await ctx.plugin(plugin);
  await ctx.plugin(Approval, { policy });
  if (answer) ctx.on('approval/request', answer);

  const data = new ArraySessionData(checkSessionLog('fixture', undefined, undefined, undefined, 'snapshot'), ctx.sessionData);
  const session = ctx.sessions.prepare(data, { mode: 'create' });
  const leave = ctx.sessions.enter(session);
  ctx.sessions.announce(session);
  session.append('turn/start', { turn: 1 });

  const hub = ctx.deviceHub;
  const devices = { A: phone(hub, 'A'), B: phone(hub, 'B') };
  const phones = Object.freeze({ A: devices.A.controls, B: devices.B.controls });
  const pending = new Map();
  let tick = 0;
  const host = {
    approval: ctx.approval, agent: { session }, phones,
    now: () => tick, boundDevice: peer => hub.lookup(peer)?.id,
    deliver: header => devices[header.device].receive(header),
    watch(check) {
      const { promise, resolve } = Promise.withResolvers();
      pending.set(check, promise);
      return () => { pending.delete(check); resolve(); };
    },
  };
  return {
    phones,
    request: spec => prepare(host, spec),
    advance(ms) {
      if (!Number.isSafeInteger(ms) || ms < 0 || !Number.isSafeInteger(tick + ms)) throw new TypeError();
      tick += ms;
      for (const check of pending.keys()) check();
    },
    binding: host.boundDevice,
    directory: id => hub.get(id),
    audit: () => session.readEvents(),
    async close() {
      phones.A.disconnect();
      phones.B.disconnect();
      // Withdraw unfinished asks before closing their official audit turn.
      for (const check of pending.keys()) check();
      await Promise.all(pending.values());
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
      leave();
      await ctx.fiber.dispose();
    },
  };
}
