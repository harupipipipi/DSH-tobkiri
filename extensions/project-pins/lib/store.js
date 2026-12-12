// This domain owns exactly one document. The registry remains the sole
// authority for project membership, archival and global pins.
function permitted(ctx, kind, id) {
  return ctx.invocation?.peer?.principal?.kind === 'owner'
    && !ctx.invocation.signal?.aborted && ctx.remoteAccess.allows({ kind, id });
}

function memberIds(workspace) {
  return new Set(workspace.getSessionHeaders()
    .filter(row => row.origin !== 'subagent' && row.origin !== 'side')
    .map(row => row.id));
}

function visible(ctx, workspaceId) {
  if (!permitted(ctx, 'workspace', workspaceId)) throw Error('Project unavailable');
  const workspace = ctx.workspaceRegistry.get(workspaceId);
  if (!workspace) throw Error('Project unavailable');
  const ids = memberIds(workspace);
  for (const archived of ctx.workspaceRegistry.archivedSessionIds) ids.delete(archived);
  return ids;
}

export function projectPins(document) {
  let tail = Promise.resolve();

  function read(ctx, workspaceId, conflict = false) {
    const members = visible(ctx, workspaceId);
    const { revision, pairs } = document.get();
    const sessionIds = pairs.filter(([project, id]) => project === workspaceId
      && members.has(id) && permitted(ctx, 'session', id)).map(([, id]) => id);
    return { revision, sessionIds, conflict };
  }

  function change(ctx, workspaceId, sessionId, pinned, expectedRevision) {
    // Read and validate on this write's turn, never from a stale browser list.
    const result = tail.then(async () => {
      const members = visible(ctx, workspaceId);
      if (!permitted(ctx, 'session', sessionId) || !members.has(sessionId)) throw Error('Session unavailable');
      const { revision, pairs } = document.get();
      if (revision !== expectedRevision) return read(ctx, workspaceId, true);
      const match = ([project, id]) => project === workspaceId && id === sessionId;
      if (pairs.some(match) === pinned) return read(ctx, workspaceId);

      // Discard detached pairs on a successful edit, never on a read or a
      // filtered view. Archive preserves membership, so it only hides the pin.
      const membership = new Map();
      const next = pairs.filter(pair => {
        if (match(pair)) return false;
        const [project, id] = pair;
        if (!membership.has(project)) membership.set(project, new Set(ctx.workspaceRegistry.get(project)?.sessionIds));
        return membership.get(project).has(id);
      });
      if (pinned) next.unshift([workspaceId, sessionId]);
      await document.set({ revision: revision + 1, pairs: next });
      const state = read(ctx, workspaceId);
      if (state.sessionIds.includes(sessionId) !== pinned) throw Error('Membership changed');
      return state;
    });
    tail = result.then(() => undefined, () => undefined);
    return result;
  }
  return {
    read: (ctx, workspaceId) => tail.then(() => read(ctx, workspaceId)),
    change, settled: () => tail,
  };
}
