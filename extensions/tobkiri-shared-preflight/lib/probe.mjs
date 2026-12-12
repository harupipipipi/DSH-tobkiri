import { bind, confirmOnce } from './owner.mjs';
import { dispatch } from './transport.mjs';

let prompting = false;

// Trusted Host code only. No HTTP/IPC method, tool input, session transcript,
// client-asserted answer, or default credential service is consulted.
export async function* probeStream(ctx, source, lease, signal) {
  if (prompting) {
    yield Object.freeze({ status: 'blocked' });
    return;
  }
  prompting = true;
  const scope = new AbortController();
  const state = { attempted: false, confirmed: false };
  let detach, declined = false;
  try {
    const stop = signal === undefined ? scope.signal : AbortSignal.any([scope.signal, signal]);
    detach = ctx.effect(() => () => scope.abort(), 'shared model admission');
    const grant = bind(ctx, source, lease, stop);
    if (await confirmOnce(grant)) yield* dispatch(grant, source, state);
    else declined = true;
  } catch {
    // A consumed grant never becomes reusable. Loss of the reply after the
    // last send boundary must not be reported as a safe-to-retry refusal.
  } finally {
    scope.abort();
    prompting = false;
    await detach?.();
  }
  const status = state.confirmed ? 'verified' : state.attempted ? 'unconfirmed' :
    declined ? 'declined' : 'blocked';
  yield Object.freeze({ status });
}

// Buffered consumers use exactly the same prepared stream and permission.
export async function probe(ctx, source, lease, signal) {
  let last;
  for await (const event of probeStream(ctx, source, lease, signal)) last = event;
  return last;
}
