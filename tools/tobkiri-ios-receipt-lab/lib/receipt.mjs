// In-memory test contract. No URL, command, arbitrary action registry or transport.
import { randomUUID } from 'node:crypto';

export const action = 'fixture.parity';
export const lifetime = 30_000;

function shape(value, fields) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const keys = Reflect.ownKeys(value);
  return keys.length === fields.length && keys.every(k => {
    const field = Object.getOwnPropertyDescriptor(value, k);
    return fields.includes(k) && field.enumerable && 'value' in field;
  });
}

function valid(spec) {
  return shape(spec, ['device', 'action', 'input']) && ['A', 'B'].includes(spec.device)
    && spec.action === action && shape(spec.input, ['digit'])
    && Number.isInteger(spec.input.digit) && spec.input.digit >= 0 && spec.input.digit <= 9;
}

// A fixture receipt is only recognized on the original in-memory Peer.
// No claim of authenticity for an object received over a network.
function matches(data, header) {
  const fields = Object.keys(header);
  if (!shape(data, [...fields, 'outcome', 'value'])) return false;
  if (!fields.every(k => data[k] === header[k])) return false;
  if (data.outcome === 'completed') return data.value === (header.digit % 2 ? 'odd' : 'even');
  return ['cancelled', 'failed'].includes(data.outcome) && data.value === null;
}

export function prepare(host, spec) {
  if (!valid(spec)) throw new TypeError('Unsupported fixture request.');
  const phone = host.phones[spec.device];
  const { peer, generation } = phone;
  const header = Object.freeze({
    device: spec.device, action, digit: spec.input.digit, generation, peerId: peer.id,
    requestId: randomUUID(), nonce: randomUUID(), expiresAt: host.now() + lifetime,
  });
  const audit = [];
  const withdraw = new AbortController();
  let state, result;

  function mark(next, reason) {
    state = next;
    audit.push(Object.freeze({ state, at: host.now(), ...(reason && { reason }) }));
  }
  mark('prepared');

  // Re-check before and after the asynchronous approval and again at handoff
  // and callback. Reconnection or re-registration does not revive a grant.
  function current() {
    if (!['prepared', 'confirming', 'accepted', 'handed_off'].includes(state)) return false;
    const reason = host.now() >= header.expiresAt ? 'expired'
      : peer !== phone.peer || peer.signal.aborted || host.boundDevice(peer) !== header.device ? 'disconnected'
      : phone.status !== 'ready' ? phone.status
      : !phone.registered ? 'not_registered'
      : generation !== phone.generation ? 'changed' : null;
    if (!reason) return true;
    mark(state === 'handed_off' ? 'unknown_after_handoff' : 'blocked', reason);
    withdraw.abort();
    return false;
  }

  return Object.freeze({
    async approve() {
      if (!current() || state !== 'prepared') return;
      mark('confirming');
      const stop = host.watch(current);
      let decision;
      try {
        decision = await host.approval.request({
          agent: host.agent, toolName: 'tobkiri-ios-receipt-lab', callId: header.requestId,
          reason: '[模擬] 端末 ' + header.device + ' / 登録世代 ' + generation + ' / ' + action
            + ' / 数字 ' + header.digit + ' の偶奇判定を1回。実機送信なし。模擬期限 ' + header.expiresAt + ' ms',
          signal: withdraw.signal,
        });
      } catch {
        decision = 'unavailable';
      } finally {
        stop();
      }
      if (!current() || state !== 'confirming') return;
      if (decision === 'allowed-once') mark('accepted');
      else if (decision === 'cancelled') mark('cancelled', 'approval');
      else mark('blocked', decision === 'rejected' ? 'denied' : 'no_approval');
    },

    handoff() {
      if (!current() || state !== 'accepted') return null;
      const reply = host.deliver(header);
      if (reply) mark('handed_off');
      else mark('blocked', 'denied');
      return reply;
    },

    notify(source, receipt) {
      current();
      if (source !== peer || !matches(receipt, header)) return 'ignored';
      if (result === receipt.outcome) return 'duplicate';
      if (state !== 'handed_off') return 'ignored';
      result = receipt.outcome;
      mark(result);
      return 'recorded';
    },

    cancel() {
      if (!current()) return;
      // Withdrawing locally cannot prove cancellation on a device.
      if (state === 'handed_off') mark('unknown_after_handoff', 'withdrawn');
      else mark('cancelled', 'withdrawn');
      withdraw.abort();
    },

    report() {
      current();
      return { state, reason: audit.at(-1).reason, events: audit.slice() };
    },
  });
}
