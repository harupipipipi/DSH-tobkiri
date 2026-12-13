import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import contract from './client.cjs';

const { project, fields } = contract;
const requireState = ok => { if (!ok) throw Error('Phase review unavailable'); };
const seal = run => createHash('sha256').update(JSON.stringify(run)).digest('hex');
export const valid = row => !!(row && Object.keys(row).length === 2 && project(row.run) && row.digest === seal(row.run));

// The Session is only a scope for this private sidecar. Read registry
// membership, never conversation contents, permission settings or goals.
function scope(ctx, sessionId, expires, now) {
  const peer = ctx.invocation?.peer;
  requireState(peer?.principal?.kind === 'owner' && !ctx.invocation.signal?.aborted && !peer.signal?.aborted);
  if (expires !== null) {
    const time = now();
    requireState(fields.expires(expires) && expires > time && expires <= time + 60000);
  }
  const registry = ctx.workspaceRegistry;
  requireState(fields.sessionId(sessionId) && !registry.archivedSessionIds.includes(sessionId)
    && ctx.remoteAccess.allows({ kind: 'session', id: sessionId }));
  const matches = registry.list().filter(w => w.sessionIds.includes(sessionId));
  const [workspace] = matches;
  requireState(matches.length === 1 && ctx.remoteAccess.allows({ kind: 'workspace', id: workspace.id })
    && workspace.getSessionHeaders().some(h => h.id === sessionId && !['side', 'subagent'].includes(h.origin)));
  return workspace.id;
}

export function ledger(table, now = Date.now) {
  // Serialize admission and persistence together. A concurrent writer must
  // see the prior receipt or fail its expected revision, not race a last put.
  let tail = Promise.resolve();
  const enqueue = task => {
    const result = tail.then(task);
    tail = result.then(() => {}, () => {});
    return result;
  };
  function checked(row, id) {
    requireState(valid(row) && row.run.id === id);
    return row.run;
  }
  function owned(row, id, sessionId, workspaceId) {
    const run = checked(row, id);
    requireState(run.sessionId === sessionId && run.workspaceId === workspaceId);
    return run;
  }
  function list(sessionId, workspaceId) {
    const rows = [];
    for (const [id, row] of table.entries()) {
      if (row.run.sessionId !== sessionId || row.run.workspaceId !== workspaceId) continue;
      const run = checked(row, id);
      rows.push({ id, goal: run.goal });
    }
    return rows;
  }
  async function persist(ctx, run, expires) {
    const { id, sessionId, workspaceId } = run;
    requireState(project(run) && scope(ctx, sessionId, expires, now) === workspaceId);
    await table.put(id, { run, digest: seal(run) });
    // If the connection or permission changed after the commit, never send
    // stale data. Restore must reconcile; do not guess whether a write stuck.
    requireState(scope(ctx, sessionId, expires, now) === workspaceId);
    return owned(table.get(id), id, sessionId, workspaceId);
  }
  return {
    settled: () => tail,
    list: (ctx, sessionId) => enqueue(() => list(sessionId, scope(ctx, sessionId, null, now))),
    restore: (ctx, sessionId, id) => enqueue(() => {
      const workspaceId = scope(ctx, sessionId, null, now);
      requireState(fields.runId(id));
      return owned(table.get(id), id, sessionId, workspaceId);
    }),
    begin: (ctx, sessionId, id, goal, expires) => enqueue(() => {
      requireState(fields.runId(id) && fields.goal(goal) && fields.expires(expires));
      const workspaceId = scope(ctx, sessionId, expires, now);
      const row = table.get(id);
      if (row) {
        const run = owned(row, id, sessionId, workspaceId);
        requireState(run.goal === goal);
        return run;
      }
      requireState(list(sessionId, workspaceId).length < 24);
      return persist(ctx, { id, sessionId, workspaceId, goal, events: [] }, expires);
    }),
    append: (ctx, sessionId, id, revision, entry, expires) => enqueue(() => {
      requireState(fields.runId(id) && fields.revision(revision) && fields.entry(entry) && fields.expires(expires));
      const workspaceId = scope(ctx, sessionId, expires, now);
      const run = owned(table.get(id), id, sessionId, workspaceId);
      const prior = run.events[revision];
      if (prior) {
        requireState(isDeepStrictEqual(prior, entry));
        return run;
      }
      requireState(revision === run.events.length && !project(run).blocked);
      return persist(ctx, { ...run, events: [...run.events, entry] }, expires);
    }),
  };
}
