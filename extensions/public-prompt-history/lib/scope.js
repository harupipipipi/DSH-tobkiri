import { createHash } from 'node:crypto';
import contract from './client.cjs';

// Only a live Session's identity and owner scope. No projections, messages,
// prompt assembly, settings, request inspection, provider or Agent reads.
export function scopeOf(ctx, sessionId) {
  try {
    const peer = ctx.invocation?.peer;
    if (!contract.session(sessionId) || peer?.principal?.kind !== 'owner'
      || ctx.invocation.signal?.aborted || peer.signal?.aborted
      || !ctx.remoteAccess.allows({ kind: 'session', id: sessionId })
      || ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) return null;
    const matches = ctx.workspaceRegistry.list().filter(w => w.sessionIds.includes(sessionId));
    const [workspace] = matches;
    if (matches.length !== 1 || !contract.session(workspace.id)
      || !ctx.remoteAccess.allows({ kind: 'workspace', id: workspace.id })
      || !workspace.getSessionHeaders().some(h => h.id === sessionId && h.origin === undefined)) return null;
    const live = ctx.sessions.get(sessionId);
    const h = live?.header;
    if (!h || h.id !== sessionId || h.origin !== undefined || h.parentSession !== undefined
      || (h.delegationDepth ?? 0) !== 0 || h.isSeeded !== false || live.inheritedEventCount !== 0
      || !Number.isSafeInteger(h.createdAt) || h.createdAt <= 0) return null;
    const profile = ctx.profileContext.name;
    const key = createHash('sha256').update(JSON.stringify([profile, workspace.id, sessionId, h.createdAt])).digest('hex');
    const value = { profile, key };
    return contract.scope(value) ? value : null;
  } catch {
    return null;
  }
}
