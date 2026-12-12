// Real DSH services; only this test's randomly named storage is used.
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Context } from '@deepseek-ai/cordis';
import { buildSessionHeader, SessionId } from '@deepseek-ai/dsh-session';
import SessionStore from '@deepseek-ai/dsh-session-store';
import PersistedData from '@deepseek-ai/dsh-session-data-persisted';
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl';
import ProjectionRegistry from '@deepseek-ai/dsh-session-projection';
import ProjectionCache from '@deepseek-ai/dsh-session-projection-cache';
import Storage from '@deepseek-ai/dsh-storage';
import * as Json from '@deepseek-ai/dsh-storage-json';
import * as Domain from '@deepseek-ai/dsh-storage-domain';
import * as plugin from '../lib/index.js';

export async function withHistory(test) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-topic-icons-'));
  let ctx;
  const open = async () => {
    ctx = new Context();
    await ctx.plugin(Storage);
    await ctx.plugin(Json, { root });
    await ctx.plugin(Domain, { backend: 'json' });
    await ctx.plugin(SessionStore);
    await ctx.plugin(Jsonl, { root: join(root, 'sessions'), compression: 'none' });
    await ctx.plugin(PersistedData);
    await ctx.plugin(ProjectionRegistry);
    await ctx.plugin(plugin);
    await ctx.plugin(ProjectionCache, { writeEveryEvents: 50, writeIntervalMs: 60000 });
  };
  const sessions = new Map();
  async function close() {
    for (const { data, detach } of sessions.values()) {
      await data.close();
      detach();
    }
    sessions.clear();
    await ctx.fiber.dispose();
  }
  try {
    await open();
    await test({
      async create(name) {
        const header = buildSessionHeader(SessionId(name));
        const data = await ctx.sessionData.create(header, {});
        const session = ctx.sessions.prepare(data, { mode: 'create' });
        await data.flush();
        sessions.set(name, { session, data, detach: ctx.sessions.enter(session) });
        ctx.sessions.announce(session);
        return header;
      },
      rename(name, title) {
        sessions.get(name).session.append('session/title', { title, source: { kind: 'user' }, messageSeqs: [] });
      },
      summary(name) {
        const registry = ctx.sessionProjections;
        return registry.getProjections(sessions.get(name).session, registry.summaryKeys()).values;
      },
      async restart() {
        for (const { session } of sessions.values()) await ctx.sessionProjectionCache.write(session);
        await close();
        await open();
      },
      cached(header) {
        const registry = ctx.sessionProjections;
        return registry.getProjectionsFromCache(header, registry.summaryKeys())?.values;
      },
      async reopen(header) {
        const data = await ctx.sessionData.open(header.id, { mode: 'read' });
        return ctx.sessionProjections.getProjections(data).values;
      },
    });
  } finally {
    try { await close(); }
    finally { await rm(root, { recursive: true, force: true }); }
  }
}
