import { createHash, randomUUID } from 'node:crypto';

const slots = ['order', 'limit'];
const roles = ['cards', 'grid'];
const modes = ['private', 'paired', 'readonly'];
const actions = ['register', 'write', 'allow', 'handoff', 'erase', 'reset', ...modes];
const format = 'receipt-view/v1';
const maxReceipts = 64;
const idOK = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const integer = value => Number.isSafeInteger(value) && value > 0;
const choice = (slot, value) => slot === 'order'
  ? ['newest', 'oldest'].includes(value) : [5, 10, 20].includes(value);
const rightShape = (value, ...keys) => !!value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
const other = role => role === 'cards' ? 'grid' : 'cards';
const blank = owner => ({ owner, mode: 'private', phase: 'unused', value: null });

function validStore(slot, row) {
  if (!rightShape(row, 'owner', 'mode', 'phase', 'value') || !modes.includes(row.mode)) return false;
  if (row.phase === 'erased') return row.owner === null && row.value === null && row.mode === 'private';
  return roles.includes(row.owner) && (row.phase === 'unused' ? row.value === null
    : row.phase === 'stored' && choice(slot, row.value));
}

export function validMarker(scope, mark) {
  return rightShape(mark, 'scope', 'epoch', 'format') && mark.scope === scope
    && mark.format === format && idOK(mark.epoch);
}

export function validBook(scope, book) {
  if (!rightShape(book, 'marker', 'rev', 'stores', 'receipts') || !validMarker(scope, book.marker)
    || !integer(book.rev) || !rightShape(book.stores, ...slots)
    || !slots.every(slot => validStore(slot, book.stores[slot]))
    || !Array.isArray(book.receipts) || book.receipts.length !== Math.min(book.rev, maxReceipts)) return false;
  const seen = new Set();
  const valid = book.receipts.every((r, i) => {
    if (!rightShape(r, 'id', 'rev', 'at', 'slot', 'action', 'from', 'to', 'writer')
      || !idOK(r.id) || seen.has(r.id) || r.rev !== book.rev - i || !integer(r.at)
      || !actions.includes(r.action) || ![r.from, r.to, r.writer].every(x => x === null || roles.includes(x))) return false;
    seen.add(r.id);
    if (r.action === 'register') return r.id === book.marker.epoch && r.rev === 1 && r.slot === null
      && r.from === null && r.to === 'cards' && r.writer === null;
    if (r.rev === 1 || !slots.includes(r.slot)) return false;
    if (r.action === 'reset') return !r.from && !!r.to && !r.writer;
    if (r.action === 'erase') return !!r.from && !r.to && !r.writer;
    if (r.action === 'handoff') return !!r.from && r.to === other(r.from) && !r.writer;
    return !!r.from && r.to === r.from && (r.action === 'allow' ? r.writer === other(r.from)
      : r.action === 'write' ? !!r.writer : !r.writer);
  });
  if (!valid) return false;
  // Check every ownership, usage and policy transition still evidenced by
  // the bounded receipt window. Missing earlier history is not inferred.
  for (const slot of slots) {
    let owner, mode, phase, needsAllowance = false;
    for (const receipt of [...book.receipts].reverse()) {
      const { action, from, to, writer } = receipt;
      if (receipt.slot && receipt.slot !== slot) continue;
      if (owner !== undefined && owner !== from) return false;
      owner = to;
      if (['handoff', 'reset', 'erase', 'register'].includes(action) || modes.includes(action)) {
        mode = modes.includes(action) ? action : 'private';
        needsAllowance = true;
      }
      if (action === 'reset' || action === 'register') phase = 'unused';
      if (action === 'erase') phase = 'erased';
      if (writer) {
        if (writer !== owner) {
          // A grant can predate the retained window, but not a witnessed
          // ownership or policy change. Any peer write proves paired mode
          // at that revision; this evidence never creates a live grant.
          if ((mode !== undefined && mode !== 'paired') || (needsAllowance && action !== 'allow')) return false;
          mode = 'paired';
          needsAllowance = false;
        }
        phase = 'stored';
      }
    }
    const row = book.stores[slot];
    if ((owner !== undefined && owner !== row.owner) || (mode && mode !== row.mode)
      || (phase && phase !== row.phase)) return false;
  }
  return true;
}

class Denial extends Error {}
function ensure(condition, code = 'invalid') {
  if (!condition) throw new Denial(code);
}

// Two fixed, independently mounted consumer entries. This broker is a
// cooperative contract; a Cordis plugin in the same process is not sandboxed.
export function broker({ profile, scope, open, now = Date.now, elapsed = () => performance.now() }) {
  const pending = new Map(), grants = new Set(), mounts = { cards: new Set(), grid: new Set() };
  let generation = randomUUID(), closed = false, blocked = false, queue = Promise.resolve();
  function mount(role, version, schema) {
    ensure(roles.includes(role) && !closed);
    const instance = { valid: version === '0.1.0' && schema === format };
    function invalidate() {
      generation = randomUUID();
      pending.clear();
      grants.clear();
    }
    mounts[role].add(instance);
    invalidate();
    return () => { if (mounts[role].delete(instance)) invalidate(); };
  }
  function present(role) {
    return mounts[role].size === 1 && [...mounts[role]][0].valid;
  }
  function checkLive(actor, peer) {
    ensure(!closed && peer?.principal?.kind === 'owner' && peer.id && peer.signal?.aborted === false, 'denied');
    ensure(actor === null || (roles.includes(actor) && present(actor)), 'inactive');
    ensure(!blocked, 'unknown');
    ensure(roles.every(role => !mounts[role].size || present(role)), 'incompatible');
  }
  function load({ marker, data }) {
    const m = marker.get('main'), book = data.get('main');
    if (marker.size === 0 && data.size === 0) return null;
    // A missing stored value, medium or enrolment marker is not an empty
    // registration. Neither partial initialization nor recovery writes here.
    ensure(marker.size === 1 && data.size === 1 && validMarker(scope, m)
      && validBook(scope, book) && m.epoch === book.marker.epoch, 'missing');
    return book;
  }
  function stamp(book) {
    return createHash('sha256').update(JSON.stringify([scope, generation,
      book?.marker.epoch, book?.rev])).digest('hex');
  }
  function status(book) {
    const stores = {};
    if (book) for (const slot of slots) {
      const { owner, mode, phase } = book.stores[slot];
      stores[slot] = { owner, mode, phase, allowed: grants.has(slot) ? other(owner) : null };
    }
    return { profile, format, stamp: stamp(book), active: roles.filter(present),
      rev: book?.rev ?? 0, stores, receipts: book?.receipts ?? [] };
  }
  function view(book, actor) {
    const settings = {};
    for (const slot of slots) {
      const row = book.stores[slot];
      if (row.owner === null || !present(row.owner) || (row.owner !== actor && row.mode === 'private')) continue;
      settings[slot] = { value: row.value, writable: row.owner === actor || row.mode === 'paired' };
    }
    return { settings };
  }

  function plan(book, actor, req) {
    const { slot, action } = req;
    if (!book) {
      ensure(actor === null && action === 'register' && slot === null && present('cards'), 'inactive');
      return { slot, action, from: null, to: 'cards', writer: null };
    }
    ensure(slots.includes(slot));
    const row = book.stores[slot], from = row.owner;
    const receipt = { slot, action, from, to: from, writer: actor };
    if (actor) {
      ensure(action === 'write' && choice(slot, req.value));
      if (from !== actor) {
        ensure(from && present(from) && row.mode !== 'private', 'private');
        ensure(row.mode === 'paired', 'readonly');
        if (!grants.has(slot)) receipt.action = 'allow';
      }
      ensure(req.value !== row.value, 'unchanged');
    } else if (action === 'reset') {
      ensure(row.phase === 'erased' && roles.filter(present).length === 1, 'inactive');
      receipt.to = roles.find(present);
    } else if (action === 'handoff' || action === 'erase') {
      ensure(from && !present(from), 'owner-active');
      receipt.to = action === 'erase' ? null : other(from);
      ensure(!receipt.to || present(receipt.to), 'inactive');
    } else {
      ensure(modes.includes(action) && from && present(from));
      ensure(action === 'private' || present(other(from)), 'inactive');
      ensure(action !== row.mode, 'unchanged');
    }
    return receipt;
  }
  function next(current, proposal) {
    const { id, intent, req } = proposal;
    const { slot, action, to } = intent;
    const receipt = { id, ...intent, rev: (current?.rev ?? 0) + 1, at: now() };
    const stores = current ? { ...current.stores } : { order: blank('cards'), limit: blank('cards') };
    if (slot) {
      const row = stores[slot];
      if (action === 'write' || action === 'allow') stores[slot] = { ...row, phase: 'stored', value: req.value };
      else if (action === 'handoff') stores[slot] = { ...row, owner: to, mode: 'private' };
      else if (action === 'erase') stores[slot] = { ...blank(null), phase: 'erased' };
      else if (action === 'reset') stores[slot] = blank(to);
      else stores[slot] = { ...row, mode: action };
    }
    const book = { marker: current?.marker ?? { scope, epoch: id, format }, rev: receipt.rev, stores,
      receipts: [receipt, ...(current?.receipts ?? [])].slice(0, maxReceipts) };
    ensure(validBook(scope, book));
    return book;
  }

  function current(p) {
    return p.expires > now() && p.until > elapsed();
  }
  function recheck(book, proposal, peer) {
    checkLive(null, peer);
    ensure(current(proposal), 'expired');
    ensure(proposal.writable(), 'denied');
    const { req, intent } = proposal;
    ensure(stamp(book) === req.stamp && JSON.stringify(plan(book, intent.writer, req))
      === JSON.stringify(intent), 'stale');
    return next(book, proposal);
  }
  async function commit(tables, book, proposal, peer) {
    const { intent } = proposal;
    try {
      if (!book) {
        const initial = recheck(null, proposal, peer);
        await tables.marker.put('main', initial.marker);
        // First enrolment has two durable steps. Never replace an existing
        // row or resume a marker-only state as though it were unused.
        checkLive(null, peer);
        ensure(current(proposal) && proposal.writable() && stamp(null) === proposal.req.stamp && !tables.data.size, 'stale');
        await tables.data.put('main', initial);
      } else {
        await tables.data.update('main', atSlot => recheck(atSlot, proposal, peer));
      }
    } catch (error) {
      if (book && error instanceof Denial) throw error;
      // A failed acknowledgement is not proof of rollback.
      blocked = true;
      pending.clear();
      throw new Denial('unknown');
    }
    if (intent.action !== 'write') grants.delete(intent.slot);
    if (intent.action === 'allow' && proposal.req.stamp === stamp(book)) grants.add(intent.slot);
    checkLive(null, peer);
    return { receipt: load(tables).receipts[0] };
  }

  async function run(actor, req, peer, writable) {
    checkLive(actor, peer);
    const tables = await open();
    checkLive(actor, peer);
    const book = load(tables);
    if (actor === null && rightShape(req, 'op') && req.op === 'status') return status(book);
    if (actor && rightShape(req, 'op', 'stamp') && req.op === 'view') {
      ensure(book && req.stamp === stamp(book), 'stale');
      return view(book, actor);
    }
    if (actor === null && rightShape(req, 'op', 'id') && idOK(req.id)) {
      const receipt = book?.receipts.find(r => r.id === req.id);
      if (req.op === 'lookup') return { receipt: receipt ?? null };
      const proposal = pending.get(req.id);
      ensure(proposal && proposal.peer === peer.id && current(proposal), 'expired');
      pending.delete(req.id);
      if (req.op === 'cancel') return { cancelled: true };
      ensure(req.op === 'approve' && writable(), 'denied');
      return commit(tables, book, proposal, peer);
    }
    ensure(req?.op === 'prepare' && rightShape(req, 'op', 'stamp', 'slot', 'action', ...(actor ? ['value'] : [])));
    ensure(writable(), 'denied');
    ensure(req.stamp === stamp(book), 'stale');
    for (const [id, p] of pending) if (!current(p)) pending.delete(id);
    ensure(pending.size < 16, 'busy');
    const intent = plan(book, actor, req), id = randomUUID(), expires = now() + 60000;
    pending.set(id, { id, peer: peer.id, req: { ...req }, intent, writable, expires, until: elapsed() + 60000 });
    return { id, intent: { ...intent }, expires, ...(actor ? { value: req.value } : {}) };
  }

  // Covers enrolment, preview, cancellation and receipt reads as well as
  // publication. No cross-process exclusion is provided by this queue.
  function request(actor, req, peer, writable) {
    const runOne = async () => {
      try { return structuredClone(await run(actor, req, peer, writable)); }
      catch (error) { return { error: error instanceof Denial ? error.message : 'unavailable' }; }
    };
    queue = queue.then(runOne, runOne);
    return queue;
  }
  return { mount, request, close() { closed = true; pending.clear(); return queue; } };
}
