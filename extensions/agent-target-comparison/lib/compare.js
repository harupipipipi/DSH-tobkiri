import { randomBytes } from 'node:crypto';
import contract from './client.cjs';

const { session, seq, ref, id, valid, publicTools } = contract;
function check(ok) { if (!ok) throw Error('Unavailable'); }

// Do not open cold sessions. Restrict reads to direct, non-inherited owner
// conversations whose visible event cursor still matches the live Agent.
function current(ctx, sid, last) {
  const peer = ctx.invocation?.peer;
  check(peer?.principal?.kind === 'owner' && !ctx.invocation.signal?.aborted && !peer.signal?.aborted);
  check(session(sid) && seq(last) && ctx.remoteAccess.allows({ kind: 'session', id: sid })
    && !ctx.workspaceRegistry.archivedSessionIds.includes(sid));
  const matches = ctx.workspaceRegistry.list().filter(w => w.sessionIds.includes(sid));
  const [workspace] = matches;
  check(matches.length === 1 && ctx.remoteAccess.allows({ kind: 'workspace', id: workspace.id })
    && workspace.getSessionHeaders().some(h => h.id === sid && h.origin === undefined));
  const live = ctx.sessions.get(sid);
  const agent = ctx.agents.get(sid);
  check(live && agent?.session === live && live.header.id === sid && agent.id === sid
    && live.header.origin === undefined && live.header.parentSession === undefined
    && (live.header.delegationDepth ?? 0) === 0 && live.header.isSeeded === false
    && live.inheritedEventCount === 0 && live.seq === last + 1);
  return { workspace: workspace.id, agent };
}

const has = (obj, key) => obj != null && Object.hasOwn(obj, key);
function requires(schema, key) {
  return has(schema?.properties, key) && Array.isArray(schema.required) && schema.required.includes(key);
}

// Name and a few schema fields only. Even a matching shape does not
// authenticate the implementation or prove that a saved Flow exists.
function workflow(tool) {
  if (!tool) return null;
  const p = tool.parameters, fields = p?.properties;
  const variants = tool.output?.schema?.oneOf;
  const shape = (kind, fields) => Array.isArray(variants) && variants.some(v =>
    v?.properties?.kind?.const === kind && requires(v, 'kind') && fields.every(k => requires(v, k)));
  if (!requires(p, 'script') || fields.script?.type !== 'string'
    || !requires(p, 'meta') || fields.meta?.type !== 'object' || !requires(fields.meta, 'name')
    || !requires(fields.meta, 'description') || fields.args?.type !== 'object'
    || !shape('foreground', ['runId', 'agentsStarted', 'result'])) return 'other';
  if (!has(fields, 'run_in_background')) return 'foreground';
  return fields.run_in_background?.type === 'boolean' && shape('background', ['runId', 'jobId'])
    ? 'both' : 'other';
}

function inspect(ctx, scope) {
  const list = ctx.tools.getAll(scope);
  check(Array.isArray(list) && list.length <= 1024);
  const names = new Set(list.map(t => t.name));
  check(names.size === list.length && [...names].every(n => typeof n === 'string' && n.length > 0 && n.length <= 256));
  return { names, entry: workflow(list.find(t => t.name === 'workflow')) };
}

function minus(a, b) {
  const diff = [...a].filter(k => !b.has(k));
  return { count: diff.length, names: publicTools.filter(k => diff.includes(k)) };
}

export function createReader(liveGeneration) {
  // A random tag identifies the exact retained generation in this Host, not
  // a durable version, a credential, an approval or a future execution lease.
  const generations = new WeakMap();
  function tag(key) {
    if (!generations.has(key)) generations.set(key, randomBytes(8).toString('hex'));
    return generations.get(key);
  }
  return async (ctx, sid, last, target) => {
    try {
      check(ref(target));
      const { workspace, agent } = current(ctx, sid, last);
      const liveKey = liveGeneration(agent);
      check(liveKey);
      const route = agent.model.current();
      check(route);
      const model = { kind: 'model', provider: route.provider, id: route.model };
      const permission = ctx.permissionPresets.current(agent.session);
      const verify = () => {
        const now = current(ctx, sid, last);
        check(now.workspace === workspace && now.agent === agent && liveGeneration(agent) === liveKey);
        const live = agent.model.current();
        check(live && live.provider === model.provider && live.model === model.id
          && ctx.permissionPresets.current(agent.session) === permission);
      };
      const presets = ctx.agentPresets;
      if (target === null) {
        const rows = await presets.list();
        verify();
        const choices = rows.filter(r => r.broken === undefined && id(r.id)).map(r => ({
          kind: 'preset', id: r.id,
        }));
        const roster = { kind: 'roster', last, model, choices };
        check(valid(roster));
        return roster;
      }

      // retain() waits for a registration's eager activation. No mount,
      // select, compose, provider query or workflow creation is needed.
      const first = await presets.acquireScope(target.id);
      let second, report;
      try {
        verify();
        second = await presets.acquireScope(target.id);
        verify();
        check(first.key === second.key);
        const here = inspect(ctx, agent);
        const there = inspect(ctx, first.key);
        report = {
          kind: 'comparison', last, model, permission,
          active: { kind: 'preset', id: presets.composedPreset(agent.ctx) },
          target: { kind: 'preset', id: target.id },
          from: tag(liveKey), to: tag(first.key),
          here: here.entry, there: there.entry,
          added: minus(there.names, here.names), removed: minus(here.names, there.names),
        };
      } finally {
        try { await second?.[Symbol.asyncDispose](); } finally { await first[Symbol.asyncDispose](); }
      }
      verify();
      check(valid(report));
      return report;
    } catch {
      return { kind: 'unknown' };
    }
  };
}
