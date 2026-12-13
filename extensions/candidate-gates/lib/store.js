import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import contract from './client.cjs';

const { replay, validators } = contract;
const check = value => { if (!value) throw Error('Candidate gate unavailable'); };
const sha = value => createHash('sha256').update(value).digest('hex');
const checksum = book => sha(JSON.stringify(book));
const version = (receipt, body) => ({ receipt, body, digest: sha(body.answer), log: [] });
export const valid = row => !!(row && Object.keys(row).length === 2 && replay(row.book)
  && row.checksum === checksum(row.book) && row.book.versions.every(v => sha(v.body.answer) === v.digest));

// Registry metadata only. No Agent, transcript, command or permission changes.
function scope(ctx, sessionId, expires, now) {
  const peer = ctx.invocation?.peer;
  check(peer?.principal?.kind === 'owner' && !ctx.invocation.signal?.aborted && !peer.signal?.aborted);
  if (expires !== null) {
    const time = now();
    check(validators.expires(expires) && expires > time && expires <= time + 60000);
  }
  const registry = ctx.workspaceRegistry;
  check(validators.sessionId(sessionId) && !registry.archivedSessionIds.includes(sessionId)
    && ctx.remoteAccess.allows({ kind: 'session', id: sessionId }));
  const matches = registry.list().filter(w => w.sessionIds.includes(sessionId));
  const [workspace] = matches;
  check(matches.length === 1 && ctx.remoteAccess.allows({ kind: 'workspace', id: workspace.id })
    && workspace.getSessionHeaders().some(h => h.id === sessionId && !['side', 'subagent'].includes(h.origin)));
  return workspace.id;
}

export function store(table, now = Date.now) {
  // Serialize read/compare/write in one Host. A dropped reply is reconciled
  // by reading its receipt, not by retrying or trusting a stale UI.
  let tail = Promise.resolve();
  function queue(task) {
    const result = tail.then(task);
    tail = result.then(() => {}, () => {});
    return result;
  }
  function read(sessionId, workspaceId, id) {
    check(validators.id(id));
    const row = table.get(id);
    check(valid(row) && row.book.plan.id === id && row.book.workspaceId === workspaceId
      && row.book.sessionId === sessionId);
    return row.book;
  }
  function list(sessionId, workspaceId) {
    const rows = [];
    for (const [id, { book }] of table.entries()) {
      if (book.sessionId !== sessionId || book.workspaceId !== workspaceId) continue;
      const { plan, versions } = read(sessionId, workspaceId, id);
      rows.push({ id, target: plan.target, version: versions.length });
    }
    return rows;
  }
  async function put(ctx, book, expires) {
    const { sessionId, workspaceId, plan: { id } } = book;
    check(replay(book) && scope(ctx, sessionId, expires, now) === workspaceId);
    await table.put(id, { book, checksum: checksum(book) });
    check(scope(ctx, sessionId, expires, now) === workspaceId);
    return read(sessionId, workspaceId, id);
  }
  return {
    settled: () => tail,
    list: (ctx, sessionId) => queue(() => list(sessionId, scope(ctx, sessionId, null, now))),
    read: (ctx, sessionId, id) => queue(() => read(sessionId, scope(ctx, sessionId, null, now), id)),
    create: (ctx, sessionId, plan, body, expires) => queue(() => {
      check(validators.plan(plan) && validators.body(body) && validators.expires(expires));
      const workspaceId = scope(ctx, sessionId, expires, now);
      check(!table.get(plan.id) && list(sessionId, workspaceId).length < 24);
      return put(ctx, { sessionId, workspaceId, plan, versions: [version(plan.id, body)] }, expires);
    }),
    record: (ctx, sessionId, cursor, action, expires) => queue(() => {
      check(validators.cursor(cursor) && validators.action(action) && validators.expires(expires));
      const book = read(sessionId, scope(ctx, sessionId, expires, now), cursor.id);
      const { current, seen } = replay(book);
      check(isDeepStrictEqual(cursor, current.cursor) && !seen.has(action.receipt));
      // Replaying the proposed state verifies the next exact name, marker,
      // transitions, limits and unchanged answers before any write.
      const versions = book.versions.slice();
      if (action.result === 'change') {
        versions.push(version(action.receipt, action.body));
      } else {
        const latest = versions.pop();
        versions.push({ ...latest, log: [...latest.log, action] });
      }
      return put(ctx, { ...book, versions }, expires);
    }),
  };
}
