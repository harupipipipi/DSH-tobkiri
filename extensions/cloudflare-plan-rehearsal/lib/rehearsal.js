import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import contract from './client.cjs';

const { canonical, fields, request, response, sequence, validSlot, same, id } = contract;
const requireState = value => { if (!value) throw Error('Rehearsal unavailable'); };
const sha = s => createHash('sha256').update(s).digest('hex');
const checksum = (slot, rows) => sha(JSON.stringify([slot, rows.map(r => [r.plan.digest, r.result])]));
const cursor = (slot, rows) => ({ slot, rows, cursor: checksum(slot, rows) });
const resource = p => ({
  slot: p.slot, name: p.target, resourceId: p.resourceId, account: p.account, install: p.install, workspace: p.workspace,
  creation: p.previous ?? p.operation, revision: p.revision + 1, state: p.after, operation: p.operation,
});
export function validJournal(r) {
  return !!r && !!sequence(r.slot, r.rows) && r.rows.every(row => sha(canonical(row.plan)) === row.plan.digest)
    && same(r, cursor(r.slot, r.rows));
}
export function validFixture(r) {
  if (!r || !validSlot(r.slot) || r.slot === 'foreign' || !id(r.operation) || !id(r.creation)) return false;
  const created = r.revision === 1;
  const plan = fields(r.slot, created ? 'create' : 'stop', 0, created ? null : r.creation, r.operation, 0);
  return same(r, resource(plan)) && (created || r.operation !== r.creation);
}

// Tables are deliberately separate. A durable unknown receipt precedes
// any change to the fake resource. Nothing here can contact Cloudflare.
export function rehearsal(journals, fixtures, clock = Date.now) {
  let tail = Promise.resolve(), closed = false;
  const offers = new Map(); // At most one pending preview per fixed case, never persisted.
  function owner(ctx) {
    const call = ctx.invocation;
    requireState(!closed && call?.peer?.principal?.kind === 'owner'
      && !call.signal?.aborted && !call.peer.signal?.aborted);
  }
  function load(slot) {
    const stored = journals.get(slot);
    const book = stored === undefined ? cursor(slot, []) : stored;
    requireState(validJournal(book) && book.slot === slot);
    return book;
  }
  function matches(p) {
    const saved = fixtures.get(p.slot);
    return validFixture(saved) && same(saved, resource(p));
  }
  function status(book) {
    const { slot, rows } = book;
    const { state } = sequence(slot, rows);
    // The same-name entry belongs to another synthetic account. Never
    // look up a resource under that account, even for a read-only check.
    if (slot === 'foreign') return 'blocked';
    if (state === 'unknown') return state; // Only an explicit check inspects pending effects.
    if (state === 'empty') return fixtures.get(slot) === undefined ? state : 'blocked';
    return matches(rows.at(-1).plan) ? state : 'blocked';
  }
  function render(ctx, book, notice = 'none', review = null) {
    owner(ctx);
    const value = { ...book, state: status(book), notice, review };
    requireState(response(value));
    return structuredClone(value);
  }
  function live(plan) {
    const now = clock();
    return now >= plan.expires - 60000 && now < plan.expires;
  }
  function prepare(ctx, book, expected) {
    const { slot, rows } = book;
    const current = status(book);
    if (expected !== book.cursor || !['empty', 'running'].includes(current)) return render(ctx, book, 'stale');
    const action = current === 'empty' ? 'create' : 'stop';
    const draft = fields(slot, action, rows.length + 1, sequence(slot, rows).previous, randomUUID(), clock() + 60000);
    const plan = { ...draft, digest: sha(canonical(draft)) };
    offers.set(slot, { plan, cursor: book.cursor });
    return render(ctx, book, 'none', plan);
  }
  async function write(ctx, book, rows) {
    owner(ctx);
    const next = cursor(book.slot, rows);
    requireState(load(book.slot).cursor === book.cursor && validJournal(next));
    await journals.put(book.slot, next);
    owner(ctx);
    requireState(isDeepStrictEqual(next, load(book.slot)));
    return next;
  }
  async function finish(ctx, book, result) {
    const last = book.rows.at(-1);
    requireState(last?.result === 'unknown');
    const rows = [...book.rows.slice(0, -1), { plan: last.plan, result }];
    return render(ctx, await write(ctx, book, rows));
  }
  async function decide(ctx, book, input) {
    const { slot } = book, offered = offers.get(slot);
    if (!offered || !isDeepStrictEqual(offered.plan, input.plan)) return render(ctx, book, 'stale');
    offers.delete(slot);
    if (input.type === 'cancel') return render(ctx, book, 'cancelled');
    const { plan } = offered;
    if (!live(plan) || book.cursor !== offered.cursor || status(book) !== plan.before) return render(ctx, book, 'stale');

    const pending = await write(ctx, book, [...book.rows, { plan, result: 'unknown' }]);
    // The journal await is an interruption boundary. Check owner, time and
    // the exact previous resource again before touching the local fixture.
    owner(ctx);
    if (!live(plan) || status(book) !== plan.before) return render(ctx, pending, 'unresolved');
    if (slot === 'refused' && plan.attempt === 1) return finish(ctx, pending, 'refused');
    await fixtures.put(slot, resource(plan));
    owner(ctx);
    if (slot === 'missing' || !matches(plan)) return render(ctx, pending, 'unresolved');
    return finish(ctx, pending, 'applied');
  }
  async function handle(ctx, input) {
    owner(ctx);
    requireState(request(input));
    const book = load(input.slot);
    if (input.type === 'read') return render(ctx, book);
    if (input.type === 'prepare') return prepare(ctx, book, input.cursor);
    if (input.type === 'check') {
      const last = book.rows.at(-1);
      if (last?.result !== 'unknown' || last.plan.operation !== input.operation) return render(ctx, book, 'stale');
      if (!matches(last.plan)) return render(ctx, book, 'unresolved');
      return finish(ctx, book, 'recovered');
    }
    return decide(ctx, book, input);
  }
  return {
    async close() { closed = true; offers.clear(); await tail; },
    review(ctx, input) {
      // One Host, one serial admission queue, including read-after-failure.
      const job = tail.then(() => handle(ctx, input));
      tail = job.catch(() => {});
      return job.catch(() => { throw Error('Rehearsal unavailable'); });
    },
  };
}
