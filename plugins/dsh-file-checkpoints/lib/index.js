import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { FsError } from '@deepseek-ai/dsh-fs';
import { SandboxedFileSystem } from '@deepseek-ai/dsh-fs-sandbox';
import { check, guarded, message, policy, scopeOf, sha, snapshot, stamp } from './files.js';
import { append, capacity, ttl, vaultFor } from './vault.js';

export const inject = ['tools', 'fs', 'sessionController', 'workingDirectory', 'sandboxPolicy',
  'connection', 'sessions', 'profileContext', 'workspaceRegistry'];
const route = '/api/tobkiri-file-checkpoints';
const tools = new Set(['write', 'edit', 'apply_patch']);
const identity = record => sha(JSON.stringify([record.id, record.name, record.before, record.after]));

function verifyResult(exec, result, before, after) {
  check(!exec.signal.aborted && result.isError === false && before.hash !== after.hash);
  let change = result.value;
  if (exec.name === 'apply_patch') {
    check(change.phase === 'commit' && !change.cancelled &&
      change.operations.every(op => op.status === 'completed' && op.kind !== 'move'));
    const hits = change.operations.flatMap(op => op.changes).filter(row => row.path === before.path);
    check(hits.length === 1);
    change = hits[0];
  }
  const normalized = input => input.bytes === null ? null : Buffer.from(input.bytes).toString('utf8').replaceAll('\r\n', '\n');
  check(change.path === before.path && change.before === normalized(before) && change.after === normalized(after));
}

export function service(ctx) {
  const vault = vaultFor(ctx.profileContext.dir);
  const armed = new WeakMap();
  const active = new WeakMap();
  const tickets = new WeakMap();
  const running = new Map();
  const notices = new WeakMap();

  function match(session) {
    const selected = armed.get(session);
    if (selected && Date.now() < selected.until) return selected;
  }
  // Same point of capture as Workspace Changes. Wait for the ordinary policy
  // first. Only the explicitly armed path of this exact local execution qualifies.
  ctx.on('tools/pre-execute', (exec, next) => {
    const selected = exec.agent && match(exec.agent.session);
    if (selected && exec.host === undefined && tools.has(exec.name) && selected.agent === exec.agent) {
      active.set(exec, { selected });
    }
    return next();
  });
  for (const kind of ['write', 'edit', 'delete']) {
    ctx.on('fs/' + kind + '-intent', async (target, exec, next) => {
      const allowed = await next();
      const op = active.get(exec);
      if (!op) return allowed;
      const { selected: s } = op;
      const path = join(s.root, s.name);
      if (target.displayPath !== path && ctx.fs.processPath(target) !== path) return allowed;
      const session = s.agent.session;
      try {
        check(target.displayPath === path && ctx.fs.processPath(target) === path);
        // apply_patch checks each intent at preflight and again at commit.
        if (!op.slot) {
          check(match(session) === s);
          armed.delete(session);
          op.before = await snapshot(ctx, s, s.name, exec.signal, s.base);
          guarded(kind, op.before.version, allowed);
          op.slot = await vault.begin(s, s.name, op.before);
        }
        check(!op.observed && target.targetKey === op.before.target.targetKey);
        return guarded(kind, op.before.version, allowed);
      } catch (error) {
        notices.set(session, message(error));
        throw new FsError('The selected file checkpoint could not be verified.', 'FS_STALE_VERSION');
      }
    }, { prepend: true });
  }
  ctx.on('fs/observed', (target, observation, exec) => {
    const op = active.get(exec);
    if (op?.slot && op.before.target.targetKey === target.targetKey) op.observed = observation;
  });
  ctx.on('tools/result', (exec, result) => {
    const op = active.get(exec);
    active.delete(exec);
    if (!op?.slot) return;
    const { selected: s, before, observed } = op;
    const settle = async () => {
      check(observed?.kind === 'present' || observed?.kind === 'absent');
      const after = await snapshot(ctx, s, s.name, exec.signal, {
        parents: before.parents, version: observed.kind === 'present' ? observed.version : null,
      });
      verifyResult(exec, result, before, after);
      await vault.complete(op.slot, after);
    };
    const task = settle().catch(() => {
      notices.set(s.agent.session, '編集結果を確認できません。未確定の記録からは復元できません。');
    }).finally(() => running.delete(task));
    running.set(task, s.agent.session);
  });
  const drain = session => Promise.all([...running.keys()].filter(task => !session || running.get(task) === session));
  ctx.on('agent/turn-stopping', async ({ agent }) => { if (running.size) await drain(agent.session); });
  ctx.effect(() => async () => { await drain(); });
  ctx.on('session/event', (session, e) => {
    if (e.type === 'workspace-root/change' || e.type === 'sandbox/mode') {
      armed.delete(session);
      tickets.delete(session);
    }
  });

  async function restore(scope, data, signal) {
    const { agent } = scope;
    const ticket = tickets.get(agent.session);
    tickets.delete(agent.session);
    check(ticket && data.confirm === true && ticket.id === data.id && ticket.token === data.token
      && ticket.until > Date.now(), '確認が無効です。もう一度差分を確認してください。');
    const r = await vault.record(scope, data.id);
    check(ticket.identity === identity(r));
    const kind = r.oldText === null ? 'delete' : 'write';
    const first = await snapshot(ctx, scope, r.name, signal, r.after);
    const intent = await ctx.waterfall('fs/' + kind + '-intent', first.target, { agent }, () => undefined);
    const guard = guarded(kind, r.after.version, intent);
    // Claim before invoking the provider. A crash or an uncertain result
    // consumes the ticket rather than allowing a second mutation.
    await append(r.dir, 'claimed', { at: Date.now() });
    const now = await snapshot(ctx, scope, r.name, signal, r.after);
    check(ticket.until > Date.now() && Date.now() < r.time + ttl);
    const p = policy(ctx, agent);
    check(p.workspaceRoot === scope.root);
    signal.throwIfAborted();
    try {
      let version = null;
      if (kind === 'delete') await ctx.fs.deleteFile(now.target, guard, signal, p);
      else version = (await ctx.fs.writeBytes(now.target, Buffer.from(r.oldText), guard, signal, p)).version;
      await snapshot(ctx, scope, r.name, signal, { ...r.before, version });
      await append(r.dir, 'restored', { at: Date.now() });
    } catch {
      check(false, '復元を確認できません。変更済みの可能性があります。再実行せず対象を確認してください。');
    }
    return { message: r.name + (kind === 'delete' ? ' を作成前の不存在に戻しました。' : ' を編集前の内容に戻しました。') };
  }

  async function action(agent, data, signal) {
    await drain(agent.session);
    signal.throwIfAborted();
    check(ctx.fs instanceof SandboxedFileSystem, 'DSH 標準のローカルサンドボックスが必要です。');
    const scope = await scopeOf(ctx, agent);
    const s = agent.session;
    if (data.op !== 'list') check(data.scope === scope.key, '対象の会話またはワークスペースが変わりました。');
    switch (data.op) {
      case 'list': {
        const selected = match(s);
        return { root: scope.root, scope: scope.key, capacity, items: await vault.list(scope),
          selected: selected?.key === scope.key ? selected.name : null, notice: notices.get(s) };
      }
      case 'arm': {
        check(!match(s), '先に予約を取り消してください。');
        check((await vault.list(scope)).length < capacity, '保管庫の上限です。不要な記録を個別に破棄してください。');
        const base = await snapshot(ctx, scope, data.name, signal);
        notices.delete(s);
        armed.set(s, { ...scope, name: data.name, base: stamp(base), until: Date.now() + 600000 });
        return { message: '次の1回を予約しました。10分間有効です。' };
      }
      case 'cancel':
        armed.delete(s);
        return { message: '予約を解除しました。' };
      case 'review': {
        tickets.delete(s);
        const r = await vault.record(scope, data.id);
        const review = { name: r.name, id: r.id, oldText: r.oldText, newText: r.newText,
          version: r.after.version === null ? '不存在' : sha(r.after.version).slice(0, 16) };
        try { await snapshot(ctx, scope, r.name, signal, r.after); }
        catch { return { ...review, conflict: '競合：現在の状態が記録と異なるか、確認できません。復元不可。' }; }
        check(Date.now() < r.time + ttl);
        const token = randomUUID();
        tickets.set(s, { token, id: r.id, identity: identity(r), until: Date.now() + 60000 });
        return { ...review, token };
      }
      case 'restore': return restore(scope, data, signal);
      case 'discard':
        check(data.confirm === true);
        tickets.delete(s);
        await vault.discard(scope, data.id);
        return { message: '選んだ記録を保管庫から破棄しました。元ファイルは変更していません。' };
      default: check(false);
    }
  }

  return async (agent, data, signal) => {
    check(agent.status === 'idle', '作業が終わってから操作してください。');
    return agent.runMaintenance(held => action(agent, data, AbortSignal.any([held, signal])));
  };
}

export function localRequest(request) {
  const h = request.headers;
  const host = h.get('host');
  return request.method === 'POST' && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.test(host)
    && ['http://' + host, 'https://' + host].includes(h.get('origin'))
    && h.get('sec-fetch-site') === 'same-origin' && h.get('content-type') === 'application/json'
    && h.get('x-tobkiri-checkpoint') === '1' && !new URL(request.url).search;
}

export function apply(ctx) {
  const run = service(ctx);
  // Exact Connection routes admit authenticated owners only (not shared
  // session participants). No previews, contents or tickets enter the log.
  ctx.effect(() => ctx.connection.fetch.register({
    path: route, methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      const respond = (value, status = 200) => Response.json(value, { status,
        headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
      try {
        if (!localRequest(request)) return respond({ error: 'ローカルの本人操作が必要です。' }, 403);
        const raw = await request.text();
        check(raw.length <= 2048);
        const data = JSON.parse(raw);
        check(typeof data.session === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(data.session), '会話の ID が無効です。');
        const { agent } = await ctx.sessionController.resolveAgent(data.session);
        check(agent && agent.session.id === data.session, 'この会話を再開できません。');
        return respond(await run(agent, data, request.signal));
      } catch (e) { return respond({ error: message(e) }, 409); }
    },
  }));
}
