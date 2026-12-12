import { createHmac, randomBytes } from 'node:crypto';
import contract from './client.cjs';

const { session, seq, valid } = contract;
const keys = ['goal', 'todos', 'agentTeam'];
function check(value) { if (!value) throw Error('Unavailable plan'); }

function authorize(ctx, sid) {
  const peer = ctx.invocation?.peer;
  check(peer?.principal?.kind === 'owner' && !ctx.invocation.signal?.aborted && !peer.signal?.aborted);
  check(session(sid) && ctx.remoteAccess.allows({ kind: 'session', id: sid })
    && !ctx.workspaceRegistry.archivedSessionIds.includes(sid));
  const matches = ctx.workspaceRegistry.list().filter(w => w.sessionIds.includes(sid));
  const [workspace] = matches;
  check(matches.length === 1 && ctx.remoteAccess.allows({ kind: 'workspace', id: workspace.id })
    && workspace.getSessionHeaders().some(h => h.id === sid && h.origin === undefined));
  return workspace.id;
}

function current(ctx, sid, last) {
  const live = ctx.sessions.get(sid);
  const agent = ctx.agents.get(sid);
  check(live && agent?.session === live && live.header.id === sid && agent.id === sid
    && live.header.origin === undefined && live.header.parentSession === undefined
    && (live.header.delegationDepth ?? 0) === 0 && live.header.isSeeded === false
    && live.inheritedEventCount === 0 && seq(last) && live.seq === last + 1);
  return agent;
}

// This is the read side of Workspace activity only. Never list the Host's
// catalog, invoke archive/stop, inspect prompts, or identify a review by title.
async function schedules(ctx, sessionId) {
  if (!ctx.get('schedule')) return null;
  const activity = await ctx.waterfall('workspace/session-activity', { sessionId }, async () => []);
  const ids = [];
  for (const item of activity) {
    if (item.kind !== 'schedule') continue;
    for (const { id } of item.items) {
      check(session(id));
      ids.push(id);
    }
  }
  check(new Set(ids).size === ids.length);
  return ids.sort();
}

function waits(ctx, sid) {
  const pending = { approval: 0, question: 0, other: 0 };
  for (const { agentId, event } of ctx.typertGateway.getPendingRemoteEvents()) {
    if (agentId !== sid) continue;
    if (event === 'approval/request') pending.approval++;
    else if (event === 'user-questions/request') pending.question++;
    else pending.other++;
  }
  return pending;
}

function project(ctx, agent, last) {
  const snap = ctx.sessionProjections.getProjections(agent.session, keys);
  check(snap.asOfSeq === last && !snap.error && keys.every(k =>
    Object.hasOwn(snap.values, k) && snap.meta[k]?.seq === last && !snap.meta[k].error));
  const { goal: saved, todos, agentTeam: board } = snap.values;
  const live = ctx.goals.get(agent);
  check(board && board.failure === undefined && Array.isArray(board.tasks));
  check(todos === null || Array.isArray(todos));
  check(board.tasks.length <= 256 && (todos?.length ?? 0) <= 256);
  let goal = null;
  if (live === undefined) check(saved === null);
  else {
    const { id, revision, objective, phase, activation } = live;
    check(saved && ['id', 'revision', 'objective', 'phase'].every(k => saved.goal[k] === live[k]));
    goal = { id, revision, objective, phase, activation };
  }
  // Todo has no stable task ids. The row identity is the entire projection
  // cursor plus its index. No attempt to match texts across replacements.
  return {
    goal, todos: (todos ?? []).map(({ content, status }) => ({ content, status })),
    team: { enabled: board.enabled, tasks: board.tasks.map(t => ({
      id: t.id, revision: t.revision, subject: t.subject, status: t.status,
      owner: t.ownerId === undefined ? null : t.ownerId === agent.id ? 'この会話' : t.ownerName ?? t.ownerId,
      dependencies: [...t.blockedBy], ready: t.ready,
    })) },
  };
}

export function createReader(host) {
  let scheduleEpoch = 0;
  host.on('schedule/changed', () => { scheduleEpoch++; });
  // Weak keys expire on agent replacement. The seal is for comparing two
  // observations, not a persisted revision, user credential or permission.
  const keysByAgent = new WeakMap();
  return async (ctx, sid, last) => {
    try {
      const workspaceId = authorize(ctx, sid);
      const agent = current(ctx, sid, last);
      const epoch = scheduleEpoch;
      const ids = await schedules(ctx, sid);
      check(authorize(ctx, sid) === workspaceId && current(ctx, sid, last) === agent && epoch === scheduleEpoch);
      const report = {
        kind: 'ready', last, ...project(ctx, agent, last), pending: waits(ctx, sid),
        schedules: ids === null ? null : ids.length,
      };
      if (!keysByAgent.has(agent)) keysByAgent.set(agent, randomBytes(32));
      const seal = createHmac('sha256', keysByAgent.get(agent))
        .update(JSON.stringify([workspaceId, sid, ids, epoch, report])).digest('hex');
      const result = { ...report, seal };
      check(valid(result));
      return result;
    } catch {
      return { kind: 'unknown' };
    }
  };
}
