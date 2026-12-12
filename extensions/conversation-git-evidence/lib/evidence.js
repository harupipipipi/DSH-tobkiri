import { createHash } from 'node:crypto';
import rules from './client.cjs';

const fingerprint = input => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const blocked = { status: 'blocked', view: null };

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
      !ws.createdAt || !ws.path) return;
  return {
    session,
    key: fingerprint(['git-reference/v1', ctx.profileContext.name, workspaceId, ws.createdAt, ws.path,
      sessionId, header.createdAt, header.cwd]),
  };
}

// Ask only for the two explicit boundary events. No scans, no shell data or
// whole transcripts. A fork cannot claim a parent-owned anchor.
async function verify(session, at, current) {
  if (at.end >= session.seq || !session.isOwnSeq(at.start) || !session.isOwnSeq(at.end)) return false;
  const [begin] = await session.readEvents(at.start, at.start + 1);
  if (begin?.type !== 'turn/start' || begin.seq !== at.start || begin.time !== at.began ||
      begin.data.turn !== at.turn || !current()) return false;
  const [end] = await session.readEvents(at.end, at.end + 1);
  return end?.type === 'turn/end' && end.seq === at.end && end.time === at.ended && end.data.turn === at.turn;
}

// Ignore object-key order differences between JSON storage and the wire.
const fields = r => [r.at.turn, r.at.start, r.at.end, r.at.began, r.at.ended,
  r.repo, r.sha, r.op, r.state, r.patch];
const viewOf = (key, rows) => ({ revision: fingerprint([key, rows.map(fields)]), rows });

// One queue per loaded host plugin. Keep reads and the checked first write
// ordered; the storage domain acknowledges the update before returning.
export function service(table) {
  let previous = Promise.resolve();
  return (ctx, scope, request, write = false) => {
    async function run() {
      let attempted = false;
      try {
        if (!rules.scope(scope) || !(write ? rules.mutation(request) : rules.read(request))) return blocked;
        const initial = target(ctx, scope);
        if (!initial) return blocked;
        const { key, session } = initial;
        const current = () => target(ctx, scope)?.key === key;
        const links = await table();
        if (!current()) return blocked;
        const rows = links.get(key) ?? [];
        if (!rules.validRows(rows)) return blocked;
        const checks = new Map();
        for (const item of rows) checks.set(JSON.stringify(item.at), item.at);
        const selected = write ? request.item.at : request.at;
        if (selected) checks.set(JSON.stringify(selected), selected);
        for (const at of checks.values()) if (!current() || !(await verify(session, at, current))) return blocked;
        if (!current()) return blocked;
        const view = viewOf(key, rows);
        if (!write) return { status: 'current', view };
        if (request.revision !== view.revision) return { status: 'conflict', view };
        const item = request.item;
        const position = rows.findIndex(r => rules.key(r) === rules.key(item));
        const add = request.action === 'add';
        if (add ? position >= 0 : position < 0 ||
            JSON.stringify(fields(rows[position])) !== JSON.stringify(fields(item))) return { status: 'conflict', view };
        if (add && rows.length >= rules.LIMIT) return { status: 'limit', view };
        const updated = add ? [...rows, item] : rows.filter((_, i) => i !== position);
        if (!current()) return blocked;
        attempted = true;
        if (updated.length) await links.put(key, updated);
        else await links.delete(key);
        if (!current()) throw Error('Context changed');
        return { status: 'saved', view: viewOf(key, updated) };
      } catch {
        return attempted ? { status: 'unconfirmed', view: null } : blocked;
      }
    }
    const next = previous.then(run);
    previous = next.then(() => undefined, () => undefined);
    return next;
  };
}
