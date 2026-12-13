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

export async function web(t, mismatch = false) {
  assert.ok(process.env.DSH_RUNTIME, 'Set DSH_RUNTIME to an isolated official DSH npm prefix.');
  const modules = resolve(process.env.DSH_RUNTIME, 'node_modules');
  const manifest = join(modules, '@deepseek-ai/dsh/package.json');
  assert.equal(JSON.parse(readFileSync(manifest, 'utf8')).version, '0.3.0-rc.1');
  const from = createRequire(manifest);
  const load = name => import(pathToFileURL(from.resolve('@deepseek-ai/' + name)));
  const { initProfile } = await load('dsh-app-boot');
  const { chromium } = createRequire(import.meta.url)('playwright');
  const pkg = 'dsh-tobkiri-local-history';
  const home = mkdtempSync(join(tmpdir(), 'dsh-history-import-'));
  const work = join(home, 'working');
  const state = join(home, '.dsh');
  const profile = join(state, 'profiles/web');
  const blocked = join(home, 'blocked');
  let browser, page, child, errors = 0, outside = 0, leaks = 0;
  const requests = [];
  let loseReply = false, lostAfterSuccess = false;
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
    rmSync(home, { recursive: true, force: true });
    assert(!(attempted || outside), 'Nonlocal traffic attempted');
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
    { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
    ...(mismatch ? [{ id: 'permission', config: { defaultPreset: 'read-only', presets: {
      'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
      'read-only': { sandbox: 'read-only', approval: 'ask' },
    } } }] : []),
  ]));
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: [
    '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ] });
  async function start(addWorkspace = false) {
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
    page = await browser.newPage({ locale: 'ja-JP', viewport: { width: 1280, height: 990 }, serviceWorkers: 'block' });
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
      if (endpoint.pathname === '/api/tobkiriLocalHistory/migrate') {
        requests.push(req.postDataBuffer().length);
        if (loseReply) {
          loseReply = false;
          const reply = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          lostAfterSuccess = reply.ok() && (await reply.text()).includes('saved');
          await reply.dispose();
          return route.fulfill({ status: 503, body: 'Synthetic response loss' });
        }
      }
      return route.continue();
    });
    await page.routeWebSocket('**/*', socket => {
      const target = new URL(socket.url());
      if (target.host === host && target.protocol === 'ws:') socket.connectToServer();
      else { outside++; socket.close(); }
    });
    await page.goto(url, { waitUntil: 'load' }).catch(() => assert.fail('Failed to load local DSH'));
    if (addWorkspace) {
      await page.getByRole('button', { name: 'ワークスペースを追加', exact: true }).click();
      await page.getByText('working', { exact: true }).first().dblclick();
      await page.getByRole('button', { name: '開く', exact: true }).last().click();
    }
    await page.locator('[data-row-key^="session:"][aria-selected="true"]').first().waitFor();
    const dialog = page.getByRole('dialog', { name: 'Tobkiri のローカル履歴を移行' });
    async function launch() {
      await page.locator('[data-row-key^="workspace:"]').filter({ hasText: 'working' }).first().click({ button: 'right' });
      await page.getByText('Tobkiri のローカル履歴を移行…', { exact: true }).click();
      await dialog.locator('input[type=file], [role=alert]').first().waitFor({ state: 'attached' });
    }
    return { page, dialog, launch };
  }
  return { start, stop, state, work, home, load, requests,
    loseOneReply: () => { loseReply = true; }, lostAfterSuccess: () => lostAfterSuccess };
}
