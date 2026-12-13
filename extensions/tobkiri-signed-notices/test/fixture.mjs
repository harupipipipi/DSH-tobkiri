// Disposable official Web profile with a synthetic workspace. Keep launch
// information and the source JSON out of console output.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

async function seed(load, state, work) {
  const { Context } = await load('cordis')
  const { buildSessionHeader, SessionId } = await load('dsh-session')
  const { createUserMessage } = await load('dsh-llm')
  const { titleProjectionDefinition } = await load('dsh-session-title')
  const { z } = await load('zod')
  const ctx = new Context()
  try {
    await ctx.plugin((await load('dsh-storage')).default)
    await ctx.plugin(await load('dsh-storage-json'), { root: join(state, 'storages') })
    await ctx.plugin(await load('dsh-storage-domain'), { backend: 'json' })
    await ctx.plugin((await load('dsh-session-store')).default)
    await ctx.plugin(await load('dsh-session-persistence-jsonl'), { root: join(state, 'sessions'), compression: 'zstd' })
    await ctx.plugin((await load('dsh-session-data-persisted')).default)
    await ctx.plugin((await load('dsh-session-projection')).default)
    await ctx.sessionProjections.register(titleProjectionDefinition)
    const list = z.object({ blank: z.boolean(), lastPromptAt: z.number().nullable() })
    await ctx.sessionProjections.register({
      key: 'sessionListMetadata', stateSchema: list, stateVersion: 1,
      init: () => ({ blank: true, lastPromptAt: null }),
      apply: (s, e) => e.type === 'turn/start' ? { ...s, blank: false }
        : e.type === 'user/message' ? { ...s, lastPromptAt: e.time } : s,
      wire: { viewSchema: list, view: s => s },
    })
    await ctx.plugin((await load('dsh-session-projection-cache')).default, { writeEveryEvents: 50, writeIntervalMs: 60000 })
    for (const [id, cwd] of [['alpha', work], ['beta', work], ['delta', join(work, 'other')]]) {
      mkdirSync(cwd, { recursive: true })
      const data = await ctx.sessionData.create(buildSessionHeader(SessionId('fixture-103-' + id), { cwd }), {})
      const session = ctx.sessions.prepare(data, { mode: 'create' })
      await data.flush()
      const leave = ctx.sessions.enter(session)
      ctx.sessions.announce(session)
      for (let turn = 1; turn <= 2; turn++) {
        const step = { turn, step: 1 }
        session.append('turn/start', { turn })
        session.append('step/start', step)
        session.append('user/message', createUserMessage({
          content: [{ type: 'text', text: 'Synthetic question ' + id + ' ' + turn }], source: { kind: 'user' },
        }), { surfaceOp: 'append' })
        session.append('assistant/message', { ...step, stream: [], message: {
          id: 'reply-' + id + '-' + turn, role: 'assistant', content: [{ type: 'text', text: 'Synthetic answer ' + turn }],
          source: { kind: 'model', provider: 'offline', model: 'fixture' },
        } }, { surfaceOp: 'append' })
        session.append('step/end', step)
        session.append('turn/end', { turn, reason: { kind: 'completed' } })
      }
      session.append('session/title', { title: 'Testing ' + id, source: { kind: 'user' }, messageSeqs: [] })
      await ctx.sessionProjectionCache.write(session)
      await data.close()
      leave()
    }
  } finally { await ctx.fiber.dispose() }
}

export async function web(t) {
  assert.ok(process.env.DSH_RUNTIME, 'Set DSH_RUNTIME to an isolated official DSH npm prefix.');
  const modules = resolve(process.env.DSH_RUNTIME, 'node_modules');
  const manifest = join(modules, '@deepseek-ai/dsh/package.json');
  assert.equal(JSON.parse(readFileSync(manifest, 'utf8')).version, '0.3.0-rc.1');
  const from = createRequire(manifest);
  const load = name => import(pathToFileURL(from.resolve(name === 'zod' ? name : '@deepseek-ai/' + name)));
  const { initProfile } = await load('dsh-app-boot');
  const { chromium } = createRequire(import.meta.url)('playwright');
  const pkg = 'dsh-tobkiri-signed-notices';
  const home = mkdtempSync(join(tmpdir(), 'dsh-signed-notice-'));
  const work = join(home, 'working');
  const state = join(home, '.dsh');
  const profile = join(state, 'profiles/web');
  const blocked = join(home, 'blocked');
  let browser, page, child, errors = 0, outside = 0, leaks = 0;
  const requests = [];
  async function stop() {
    await page?.context().close();
    page = undefined;
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await Promise.race([exited, wait(4000, null, { ref: false })]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await exited;
      }
    }
  }
  t.after(async () => {
    await stop();
    await browser?.close();
    const attempted = existsSync(blocked);
    const spawned = existsSync(blocked + '.child');
    rmSync(home, { recursive: true, force: true });
    assert(!(attempted || outside), 'Nonlocal traffic attempted');
    assert.equal(spawned, false, 'CLI attempted a child process');
    assert.equal(errors, 0);
    assert.equal(leaks, 0);
  });
  mkdirSync(work);
  symlinkSync(modules, join(home, 'node_modules'), 'junction');
  initProfile(profile, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', pkg]);
  const plugin = join(profile, 'node_modules', pkg);
  mkdirSync(plugin, { recursive: true });
  for (const item of ['package.json', 'cordis.patch.yml', 'lib']) {
    cpSync(resolve(import.meta.dirname, '..', item), join(plugin, item), { recursive: true });
  }
  writeFileSync(join(profile, 'cordis.patch.yml'), JSON.stringify([
    { id: 'workspace-controller', config: { documentsDirectory: work } },
    { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
  ]));
  await seed(load, state, work);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: [
    '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ] });
  async function start() {
    await stop();
    child = spawn(process.execPath, [join(modules, '@deepseek-ai/dsh/lib/bin.js'),
      '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
      cwd: work, stdio: ['ignore', 'pipe', 'pipe'],
      env: { HOME: home, DSH_HOME: state, DSH_TELEMETRY_DISABLED: '1', PATH: process.env.PATH,
        DSH_PERMISSION_MODE: 'workspace-write',
        GUARD_LOG: blocked, NODE_OPTIONS: '--import=' + new URL('loopback.mjs', import.meta.url).href },
    });
    let output = '', url;
    const line = chunk => {
      output = (output + chunk).slice(-16384);
      if (output.includes('IGNORED-')) leaks++;
    };
    child.stdout.on('data', line);
    child.stderr.on('data', line);
    for (let i = 0; i < 300 && child.exitCode === null; i++) {
      url = output.match(/http:\/\/127\.0\.0\.1:\d+\/[^\s\x1b]+/)?.[0];
      if (url) break;
      await wait(100);
    }
    assert.ok(url, 'The temporary DSH Web host did not start');
    const { origin, host } = new URL(url);
    page = await browser.newPage({ locale: 'ja-JP', viewport: { width: 1620, height: 990 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(9500);
    page.on('pageerror', () => { errors++; });
    page.on('console', msg => { if (msg.text().includes('IGNORED-')) leaks++; });
    page.on('websocket', socket => socket.on('framesent', ({ payload }) => {
      if (payload.includes('IGNORED-')) leaks++;
    }));
    await page.route('**/*', async route => {
      const req = route.request(), endpoint = new URL(req.url());
      if (endpoint.origin !== origin) { outside++; return route.abort(); }
      if (req.postDataBuffer()?.includes('IGNORED-')) leaks++;
      if (endpoint.pathname.startsWith('/api/tobkiriSignedNotices/')) {
        requests.push(endpoint.pathname.split('/').at(-1));
        if (/Synthetic answer|Synthetic question|IGNORED-|\.dshmsg/i.test(req.postData() ?? '')) leaks++;
      }
      return route.continue();
    });
    await page.routeWebSocket('**/*', socket => {
      const target = new URL(socket.url());
      if (target.host === host && target.protocol === 'ws:') socket.connectToServer();
      else { outside++; socket.close(); }
    });
    await page.goto(url, { waitUntil: 'load' }).catch(() => assert.fail('Failed to load local DSH'));
    async function open(id) {
      const cell = page.locator('[data-row-key="session:fixture-103-' + id + '"]');
      if (!await cell.isVisible()) {
        const ws = page.locator('[data-row-key^="workspace:"]').filter({ hasText: id === 'delta' ? 'other' : 'working' }).first();
        await ws.waitFor();
        if (await ws.getAttribute('aria-expanded') === 'false') await ws.click();
      }
      await cell.click();
      await page.getByText('Synthetic question ' + id + ' 1', { exact: true }).first().waitFor();
    }
    await open('alpha');
    return { page, open };
  }
  return { home, state, work, load, requests, start, stop };
}
