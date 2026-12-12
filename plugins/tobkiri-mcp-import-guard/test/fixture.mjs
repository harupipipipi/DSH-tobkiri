// Real Web and Connectors bundles; synthetic files in a disposable DSH_HOME.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const marker = 'INERT_VALUE_NOT_A_CREDENTIAL';
export async function web(t, shared = false) {
  assert.ok(process.env.DSH_RUNTIME, 'Set DSH_RUNTIME to an isolated official DSH npm prefix.');
  const modules = resolve(process.env.DSH_RUNTIME, 'node_modules');
  const manifest = join(modules, '@deepseek-ai/dsh/package.json');
  assert.equal(JSON.parse(readFileSync(manifest, 'utf8')).version, '0.3.0-rc.1');
  const from = createRequire(manifest);
  const { initProfile } = await import(pathToFileURL(from.resolve('@deepseek-ai/dsh-app-boot')));
  const { chromium } = createRequire(import.meta.url)('playwright');
  const pkg = 'tobkiri-mcp-import-guard';
  const home = mkdtempSync(join(tmpdir(), 'dsh-mcp-review-'));
  const work = join(home, 'working');
  const state = join(home, '.dsh');
  const profile = join(state, 'profiles/web');
  const patch = join(profile, 'cordis.patch.yml');
  const common = join(state, 'cordis.patch.yml');
  const blocked = join(home, 'unexpected-io');
  const saves = [];
  let browser, child, output = '', diagnostics = '';
  let outside = false, leaked = false;
  t.after(async () => {
    await browser?.close();
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await Promise.race([exited, wait(3500, null, { ref: false })]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await exited;
      }
    }
    const attempted = existsSync(blocked);
    rmSync(home, { recursive: true, force: true });
    assert(!(attempted || outside), 'Unexpected command, connection, or nonlocal traffic');
    assert(!(leaked || output.includes(marker) || diagnostics.includes(marker)), 'Synthetic marker leaked');
  });
  mkdirSync(work);
  initProfile(profile, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app',
    '@deepseek-ai/dsh-client-ui-connectors', pkg]);
  mkdirSync(join(profile, 'node_modules'), { recursive: true });
  symlinkSync(modules, join(home, 'node_modules'), 'junction');
  symlinkSync(resolve(import.meta.dirname, '..'), join(profile, 'node_modules', pkg), 'junction');
  if (shared) writeFileSync(common, '[]');
  writeFileSync(patch, JSON.stringify([
    { id: 'mcp-manager', config: { servers: {
      keep: { transport: 'streamable-http', url: 'http://127.0.0.1:46532/mcp', enabled: false },
    } } },
    { insert: [{ id: 'mcp-server-sample', name: '@deepseek-ai/dsh-mcp-manager/server', disabled: true,
      config: { serverName: 'fixture-command', transport: 'stdio', command: 'not-a-real-command-issue86' } }] },
    { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
  ]));

  child = spawn(process.execPath, [join(modules, '@deepseek-ai/dsh/lib/bin.js'),
    '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    cwd: work, stdio: ['ignore', 'pipe', 'pipe'],
    env: { HOME: home, DSH_HOME: state, DSH_TELEMETRY_DISABLED: '1', PATH: process.env.PATH,
      GUARD_LOG: blocked, NODE_OPTIONS: '--import=' + new URL('loopback.mjs', import.meta.url).href },
  });
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { diagnostics += chunk; });
  let url;
  for (let i = 0; i < 260 && child.exitCode === null; i++) {
    url = output.match(/http:\/\/127\.0\.0\.1:\d+\/[^\s\x1b]+/)?.[0];
    if (url) break;
    await wait(100);
  }
  assert.ok(url, 'The temporary DSH Web host did not start');
  const { origin, host } = new URL(url);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: [
    '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ] });
  const page = await browser.newPage({ locale: 'ja-JP', viewport: { width: 1280, height: 990 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(8000);
  page.on('pageerror', () => { leaked = true; });
  page.on('console', msg => { if (msg.text().includes(marker)) leaked = true; });
  page.on('websocket', socket => socket.on('framesent', ({ payload }) => {
    if (payload.includes(marker)) leaked = true;
  }));
  await page.route('**/*', route => {
    const req = route.request();
    const endpoint = new URL(req.url());
    if (endpoint.origin !== origin) { outside = true; return route.abort(); }
    if (endpoint.href.includes(marker) || req.postDataBuffer()?.includes(marker)) leaked = true;
    if (endpoint.pathname === '/tobkiri/mcp-import-guard') saves.push(req.postDataJSON());
    return route.continue();
  });
  await page.routeWebSocket('**/*', socket => {
    const target = new URL(socket.url());
    if (target.host === host && target.protocol === 'ws:') socket.connectToServer();
    else { outside = true; socket.close(); }
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => assert.fail('Failed to load local DSH'));
  await page.getByRole('button', { name: 'プラグイン', exact: true }).click();
  await page.getByText('コネクタ', { exact: true }).first().click();
  return { page, saves, common, patch, work, parse: from('yaml').parse };
}
