// Disposable shared home, distinct profiles, new browser context and random
// Web port on every boot. No user profiles, permissions, tasks or credentials.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const pkg = 'tobkiri-store-custody';
export async function web(t) {
  assert.ok(process.env.DSH_RUNTIME, 'Set DSH_RUNTIME to an isolated official DSH npm prefix.');
  const modules = resolve(process.env.DSH_RUNTIME, 'node_modules');
  const manifest = join(modules, '@deepseek-ai/dsh/package.json');
  const version = JSON.parse(readFileSync(manifest, 'utf8')).version;
  assert.ok(['0.3.0-rc.1', '0.3.0-rc.3'].includes(version), 'Use the exact official rc.1 or rc.3 runtime.');
  const { initProfile } = await import(pathToFileURL(createRequire(manifest).resolve('@deepseek-ai/dsh-app-boot')));
  const { chromium } = createRequire(import.meta.url)('playwright');
  const home = mkdtempSync(join(tmpdir(), 'dsh-store-custody-'));
  const work = join(home, 'working');
  const state = join(home, '.dsh');
  const blocked = join(home, 'unexpected-io');
  let browser, page, child;
  let outside = 0, errors = 0;

  async function stop() {
    await page?.context().close();
    page = undefined;
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await Promise.race([exited, wait(3500, null, { ref: false })]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await exited;
      }
    }
  }
  t.after(async () => {
    await stop();
    await browser?.close();
    const attempted = existsSync(blocked), spawned = existsSync(blocked + '.child');
    rmSync(home, { recursive: true, force: true });
    assert.deepEqual({ attempted, spawned, outside }, {attempted:false,spawned:false,outside:0}, 'No nonlocal requests or subprocesses');
    assert.equal(errors, 0, 'Browser error');
  });
  mkdirSync(work);
  symlinkSync(modules, join(home, 'node_modules'), 'junction');
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: [
    '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ] });

  function create(name) {
    const dir = join(state, 'profiles', name);
    initProfile(dir, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', pkg]);
    const plugin = join(dir, 'node_modules', pkg);
    mkdirSync(plugin, { recursive: true });
    for (const item of ['package.json', 'lib', 'cordis.patch.yml']) {
      cpSync(resolve(import.meta.dirname, '..', item), join(plugin, item), { recursive: true });
    }
    const patch = join(dir, 'cordis.patch.yml');
    const initial = JSON.stringify([
      { id: 'workspace-controller', config: { documentsDirectory: work } },
      { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
      { id: 'ui-settings-models', config: { credentialOnboarding: false } },
    ]);
    writeFileSync(patch, initial);
    return { name, setDisabled(...roles) {
      writeFileSync(patch, JSON.stringify([...JSON.parse(initial),
        ...roles.map(role => ({ id: 'tobkiri-receipt-' + role, disabled: true }))]));
    } };
  }

  async function boot(profile) {
    await stop();
    child = spawn(process.execPath, [join(modules, '@deepseek-ai/dsh/lib/bin.js'),
      '--profile', profile.name, '--host', '127.0.0.1', '--port', '0', '--no-open'], {
      cwd: work, stdio: ['ignore', 'pipe', 'ignore'],
      env: { HOME: home, DSH_HOME: state, DSH_TELEMETRY_DISABLED: '1', PATH: process.env.PATH,
        GUARD_LOG: blocked, NODE_OPTIONS: '--import=' + new URL('loopback.mjs', import.meta.url).href },
    });
    let output = '', url;
    child.stdout.on('data', chunk => { output += chunk; });
    for (let i = 0; i < 300 && child.exitCode === null; i++) {
      url = output.match(/http:\/\/127\.0\.0\.1:\d+\/[^\s\x1b]+/)?.[0];
      if (url) break;
      await wait(100);
    }
    assert.ok(url, 'The temporary DSH Web host did not start');
    const { origin, host, port } = new URL(url);
    page = await browser.newPage({ locale: 'ja-JP', viewport: { width: 1280, height: 990 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(8000);
    page.on('pageerror', () => { errors++; });
    const actions = [];
    await page.route('**/*', async route => {
      const req = route.request();
      const endpoint = new URL(req.url());
      if (endpoint.origin !== origin) { outside++; return route.abort(); }
      if (endpoint.pathname.startsWith('/tobkiri/store-custody/')) {
        actions.push(req.postDataJSON().op);
      }
      return route.continue();
    });
    await page.routeWebSocket('**/*', socket => {
      const target = new URL(socket.url());
      if (target.host === host && target.protocol === 'ws:') socket.connectToServer();
      else { outside++; socket.close(); }
    });
    await page.goto(url, { waitUntil: 'load' }).catch(() => assert.fail('Failed to load local DSH'));
    const button = name => page.getByRole('button', { name, exact: true });
    const post = (actor, body) => page.evaluate(async ([actor, data]) => {
      const r = await fetch('/tobkiri/store-custody/' + actor, {
        method: 'POST', body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' },
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    }, [actor, body]);
    const dialog = page.getByRole('dialog', { name: '表示データの管理' });
    async function open() {
      await button('表示データの管理').click();
      await dialog.getByText(profile.name, { exact: true }).waitFor();
      assert(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
    }
    return { page, button, dialog, actions, port, open, post };
  }
  return { create, boot, stop, state };
}
