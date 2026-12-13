import { createHash, randomUUID } from 'node:crypto';
import rules from './client.cjs';

const fingerprint = input => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const blocked = { status: 'blocked', view: null };
const conflict = { status: 'conflict', view: null };

function target(ctx, scope) {
  const { sessionId, workspaceId } = scope;
  const { signal, peer } = ctx.invocation;
  if (!['127.0.0.1', '::1'].includes(ctx.webServer.host) || peer.principal?.kind !== 'owner' ||
      signal.aborted || peer.signal.aborted || !ctx.profileContext.name ||
      !ctx.remoteAccess.allows({ kind: 'session', id: sessionId }) ||
      !ctx.remoteAccess.allows({ kind: 'workspace', id: workspaceId })) return;
  const ws = ctx.workspaceRegistry.get(workspaceId);
  if (!ws?.sessionIds.includes(sessionId) || ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) return;
  const session = ctx.sessions.get(sessionId);
  const header = session?.header;
  if (!header || header.id !== sessionId || header.origin || !Number.isSafeInteger(header.createdAt) ||
      !Number.isSafeInteger(session.seq) || session.seq < 0 || !ws.createdAt || !ws.path) return;
  return {
    session,
    key: fingerprint(['git-reference/v1', ctx.profileContext.name, workspaceId, ws.createdAt, ws.path,
      sessionId, header.createdAt, header.cwd]),
  };
}

// Ask only for the two explicit boundary events. No scans, no shell data or
// whole transcripts. A fork cannot claim a parent-owned anchor.
const owns = (session, at) => at.end < session.seq && session.isOwnSeq(at.start) && session.isOwnSeq(at.end);
async function verify(session, at, current) {
  for (const [seq, time, type] of [[at.start, at.began, 'turn/start'], [at.end, at.ended, 'turn/end']]) {
    if (!current() || !owns(session, at)) return false;
    const events = await session.readEvents(seq, seq + 1);
    if (!Array.isArray(events) || events.length !== 1) return false;
    const [event] = events;
    if (event?.type !== type || event.seq !== seq || event.time !== time || event.data?.turn !== at.turn) return false;
  }
  return true;
}

// Keep the storage key stable across restarts, but never reuse a review
// after a live Session was replaced, or even a possibly committed write.
export function service(table) {
  const generations = new WeakMap();
  let previous = Promise.resolve();
  return (ctx, scope, request, write = false) => {
    let initial;
    try {
      if (!rules.scope(scope) || !(write ? rules.mutation(request) : rules.read(request))) return Promise.resolve(blocked);
      scope = structuredClone(scope);
      request = structuredClone(request);
      initial = target(ctx, scope);
      if (!initial) return Promise.resolve(blocked);
    } catch { return Promise.resolve(blocked); }
    async function run() {
      let attempted = false;
      try {
        const { key, session } = initial;
        const current = () => {
          const live = target(ctx, scope);
          return live?.key === key && live.session === session;
        };
        if (!current()) return blocked;
        const links = await table();
        const readRows = () => {
          const value = links.get(key);
          if (value === undefined) return [];
          if (!rules.validRows(value)) throw Error('Invalid reference set');
          return structuredClone(value);
        };
        if (!current()) return blocked;
        const rows = readRows();
        const selected = write ? request.reviewedAt : request.at;
        const checks = new Map();
        for (const at of [...rows.map(r => r.at), selected]) if (at) checks.set(JSON.stringify(rules.point(at)), at);
        for (const at of checks.values()) if (!(await verify(session, at, current))) return blocked;
        const stillValid = () => current() && [...checks.values()].every(at => owns(session, at));
        if (!stillValid()) return blocked;

        if (!generations.has(session)) generations.set(session, randomUUID());
        const viewOf = data => ({
          revision: fingerprint([key, generations.get(session), rules.point(selected), data.map(rules.fields)]),
          rows: data,
        });
        const view = viewOf(rows);
        if (!write) return { status: 'current', view };
        if (request.revision !== view.revision) return conflict;
        const updated = rules.change(rows, request.action, request.item);
        if (!updated || !rules.sameRows(rows, readRows())) return conflict;
        if (updated.length > rules.LIMIT) return { status: 'limit', view };
        if (!stillValid()) return blocked;

        // A resolved put/delete alone is not evidence that the expected
        // records are visible. Do not retry or repair an uncertain write.
        generations.set(session, randomUUID());
        attempted = true;
        const receipt = updated.length ? await links.put(key, structuredClone(updated)) : await links.delete(key);
        if (receipt === false || !stillValid()) throw Error('Write not acknowledged');
        const stored = readRows();
        if (!rules.sameRows(stored, updated) || !stillValid()) throw Error('Unconfirmed reference set');
        return { status: 'saved', previousRevision: view.revision, view: viewOf(stored) };
      } catch {
        return attempted ? { status: 'unconfirmed', view: null } : blocked;
      }
    }
    // Serialize reads and changes within this host plugin.
    const next = previous.then(run);
    previous = next.then(() => undefined, () => undefined);
    return next;
  };
}
