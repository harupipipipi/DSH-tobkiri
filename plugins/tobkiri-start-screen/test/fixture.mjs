// Disposable shared home, distinct profiles, new browser context and random
// Web port on every boot. No user profiles, permissions, tasks or credentials.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const pkg = 'tobkiri-start-screen';
export async function web(t) {
  assert.ok(process.env.DSH_RUNTIME, 'Set DSH_RUNTIME to an isolated official DSH npm prefix.');
  const modules = resolve(process.env.DSH_RUNTIME, 'node_modules');
  const manifest = join(modules, '@deepseek-ai/dsh/package.json');
  const version = JSON.parse(readFileSync(manifest, 'utf8')).version;
  assert(['0.3.0-rc.1', '0.3.0-rc.3'].includes(version));
  const { initProfile } = await import(pathToFileURL(createRequire(manifest).resolve('@deepseek-ai/dsh-app-boot')));
  const { chromium } = createRequire(import.meta.url)('playwright');
  const home = mkdtempSync(join(tmpdir(), 'dsh-start-screen-'));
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
    const attempted = existsSync(blocked);
    rmSync(home, { recursive: true, force: true });
    assert(!(attempted || outside), 'Unexpected nonlocal traffic');
    assert.equal(errors, 0, 'Browser error');
  });
  mkdirSync(work);
  symlinkSync(modules, join(home, 'node_modules'), 'junction');
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: [
    '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ] });

  function create(name, { duplicate = false } = {}) {
    const dir = join(state, 'profiles', name);
    const shadow = 'startup-test-shadow';
    initProfile(dir, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', pkg, ...(duplicate ? [shadow] : [])]);
    mkdirSync(join(dir, 'node_modules'), { recursive: true });
    symlinkSync(resolve(import.meta.dirname, '..'), join(dir, 'node_modules', pkg), 'junction');
    if (duplicate) {
      // A lower-ranked registration still makes the raw route ambiguous.
      const bundle = join(dir, 'node_modules', shadow);
      mkdirSync(bundle);
      writeFileSync(join(bundle, 'package.json'), JSON.stringify({
        name: shadow, version: '1.0.0', type: 'module', exports: {
          '.': './index.js', './client': './client.js', './package.json': './package.json',
        },
        dsh: { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } },
      }));
      writeFileSync(join(bundle, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: shadow, name: shadow }] }]));
      writeFileSync(join(bundle, 'index.js'), 'export function apply() {}');
      writeFileSync(join(bundle, 'client.js'),
        "window.__ModuleLoader__.load({id:'startup-test-shadow', factory() { return {inject:['slots'], apply(ctx) {" +
        "ctx.slots.inject('main', () => ctx.slots.register({name:'main', key:'schedules', priority:40}," +
        "() => 'UNEXPECTED SHADOW')); } }; } });");
    }
    const patch = join(dir, 'cordis.patch.yml');
    const initial = JSON.stringify([
      { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
      { id: 'ui-settings-models', config: { credentialOnboarding: false } },
    ]);
    writeFileSync(patch, initial);
    return { name, initial, patch, file: join(dir, '.tobkiri-start-screen.json') };
  }

  async function boot(profile, gate) {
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
      if (endpoint.pathname === '/tobkiri/start-screen') {
        actions.push(req.postDataJSON().action);
        if (gate && actions.length === 1) await gate;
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
    await button('起動画面').waitFor();
    const dialog = page.getByRole('dialog', { name: '起動画面' });
    const radio = name => dialog.getByRole('radio', { name, exact: true });
    const expectPanel = id => page.locator('[data-slot="main"][data-plugin="@deepseek-ai/dsh-client-ui-' + id + '"]').waitFor();
    async function open() {
      await button('起動画面').click();
      await dialog.getByText(profile.name, { exact: true }).waitFor();
      assert(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
    }
    async function choose(label) {
      await radio(label).check();
      const normal = label === '通常起動（会話）';
      await button(normal ? '設定を解除' : '起動画面を保存').click();
      await dialog.getByText(normal ? /^設定を解除しました/ : /^保存しました/).waitFor();
      await button('閉じる').click();
    }
    await wait(250);
    return { page, button, radio, dialog, actions, port, open, choose, expectPanel };
  }
  return { create, boot, stop, version };
}
