import { createHash, randomUUID } from 'node:crypto';

export const inject = ['connection', 'agents', 'sessions', 'sessionTitle', 'sessionQuery',
  'workspaceRegistry', 'sandboxPolicy', 'workingDirectory'];

const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(id);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Passive metadata for live, ordinary, owner-local Sessions only. No history
// opening, Agent resolution, prompt, queue, command or authorization writes.
export function metadata(ctx) {
  const generations = new WeakMap();
  function describe(id, groups) {
    const s = ctx.sessions.get(id);
    const a = ctx.agents.get(id);
    if (!s || s.id !== id || a?.session !== s || a.status !== 'idle' ||
        s.header.origin !== undefined || s.header.parentSession !== undefined ||
        s.header.delegationDepth || s.header.isSeeded || !Number.isSafeInteger(s.seq) ||
        s.seq <= 0 || ctx.sessionQuery.getListMetadata(s).blank !== false ||
        ctx.workspaceRegistry.archivedSessionIds.includes(id) ||
        ctx.workingDirectory.host(s) !== undefined) return;
    const place = ctx.workingDirectory.get(s);
    const policy = ctx.sandboxPolicy.resolve({ session: s });
    if (!place || place !== s.header.cwd || /[\p{C}]/u.test(place) ||
        place !== policy.workspaceRoot || policy.sessionId !== id ||
        !['read-only', 'workspace-write'].includes(policy.mode) ||
        a.inbox.nextTurn.length || a.inbox.nextStep.length) return;
    const owners = groups.filter(w => w.sessionIds.includes(id));
    if (owners.length !== 1 || owners[0].path !== place || !validId(owners[0].id)) return;
    const workspace = owners[0].id;
    const title = ctx.sessionTitle.get(s)?.title ?? '無題の会話';
    if (typeof title !== 'string' || !title.trim() || /[\p{Cc}\p{Bidi_Control}]/u.test(title)) return;
    if (!generations.has(a)) generations.set(a, randomUUID());
    const row = { id, title, place, workspace, revision: s.seq, mode: policy.mode };
    return { ...row, version: digest([generations.get(a), row, policy.additionalWritableRoots]) };
  }
  return ({ source, targets }) => {
    // A Liveshare installation cannot certify private Sessions without
    // querying its relay. Decline rather than reading shares or contacting it.
    if (ctx.get('liveshareShares') !== undefined || !validId(source) ||
        !Array.isArray(targets) || targets.length > 24 || !targets.every(validId) ||
        new Set(targets).size !== targets.length || targets.includes(source)) return;
    const groups = ctx.workspaceRegistry.list();
    const from = describe(source, groups);
    if (!from) return;
    const rows = [];
    for (const id of targets) {
      const to = describe(id, groups);
      if (!to || to.place !== from.place || to.workspace !== from.workspace) continue;
      rows.push({ ...to, version: digest([from.version, to.version]) });
    }
    return { rows };
  };
}

export function local(request) {
  const h = request.headers;
  const host = h.get('host');
  return request.method === 'POST' && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.test(host)
    && ['http://' + host, 'https://' + host].includes(h.get('origin'))
    && h.get('sec-fetch-site') === 'same-origin' && h.get('content-type') === 'application/json'
    && h.get('x-tobkiri-handoff') === '1' && !new URL(request.url).search;
}

export function apply(ctx) {
  const inspect = metadata(ctx);
  // DSH Connection's exact Fetch routes admit authenticated owners only.
  // The payload is just a source id and a bounded selection of recent ids.
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/tobkiri-session-handoff', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      const denied = () => new Response(null, { status: 403, headers: { 'Cache-Control': 'no-store' } });
      try {
        if (!local(request)) return denied();
        const body = await request.text();
        if (body.length > 5000) return denied();
        const input = JSON.parse(body);
        if (Object.keys(input).length !== 2 || !Object.hasOwn(input, 'source') || !Object.hasOwn(input, 'targets')) return denied();
        const result = inspect(input);
        return result ? Response.json(result, { headers: { 'Cache-Control': 'no-store' } }) : denied();
      } catch { return denied(); }
    },
  }));
}
