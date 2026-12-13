// Opt-in integration test. No existing profile, account or conversation is used.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';

if (process.argv.length !== 4) throw Error('Pass the prepared DSH node_modules and Chromium paths');
const modules = resolve(process.argv[2]);
const cli = join(modules, '@deepseek-ai/dsh/lib/bin.js');
const { chromium } = createRequire(import.meta.url)('playwright');
const home = mkdtempSync(join(tmpdir(), 'ui-check-'));
const work = join(home, 'work');
const state = join(home, '.dsh');
const plugin = join(home, 'plugin');
const env = {
  PATH: process.env.PATH, HOME: home, DSH_HOME: state, LANG: 'ja_JP.UTF-8', NO_COLOR: '1',
  DSH_TELEMETRY_DISABLED: '1', BLOCKED_LOG: join(home, 'blocked'),
  NODE_OPTIONS: '--import=' + new URL('./loopback.mjs', import.meta.url).href,
  npm_config_registry: 'http://127.0.0.1:1', npm_config_offline: 'true',
  npm_config_ignore_scripts: 'true', PNPM_DISABLE_SELF_UPDATE_CHECK: 'true', CI: '1',
};
let browser, context, child, external = 0, port = '0';
const errors = [];

const roots = ['synthetic-a', 'synthetic-b'];
function fixture(id, time) {
  return [
    { type: 'turn/start', seq: 0, time, data: { turn: 1 } },
    { type: 'turn/end', seq: 1, time: time + 1, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'session/title', seq: 2, time: time + 2, data: { title: id, messageSeqs: [], source: { kind: 'user' } } },
  ];
}
const from = createRequire(join(modules, '../package.json'));
const load = name => import(pathToFileURL(from.resolve('@deepseek-ai/' + name)));
async function persistence() {
  const { Context } = await load('cordis');
  const { JsonlSessionPersistence } = await load('dsh-session-persistence-jsonl');
  const context = new Context();
  const store = new JsonlSessionPersistence(context, { root: join(state, 'sessions') });
  return { context, store };
}
async function seed(id) {
  const { context, store } = await persistence();
  const { validateSessionLog } = await load('dsh-session-store');
  const createdAt = Date.now() - 30000;
  const header = { version: 4, id, createdAt, cwd: work, isSeeded: false };
  const events = fixture(id, createdAt);
  validateSessionLog(header, events);
  const session = await store.create(header);
  await session.append(events);
  await session.flush();
  await session.close();
  await context.fiber.dispose();
  const dir = join(state, 'storages', 'session_projcache', 'sessions');
  mkdirSync(dir, { recursive: true });
  const identity = { formatVersion: 4, createdAt, cwd: work, isSeeded: false, inheritedEventCount: 0 };
  const seq = events.at(-1).seq;
  const rows = {
    sessionListMetadata: { seq, ver: 1, val: { blank: false, lastPromptAt: null } },
    title: { seq, ver: 1, val: id },
  };
  writeFileSync(join(dir, id + '.json'), JSON.stringify({ version: 7, record: { identity, rows } }));
  return events;
}

async function start() {
  child = spawn(process.execPath, [cli, 'web', '--host', '127.0.0.1', '--port', port, '--no-open'],
    { env, cwd: work, stdio: ['ignore', 'pipe', 'pipe'] });
  // Never print or persist the temporary launch URL.
  let log = '';
  const append = batch => { log = (log + batch).slice(-4096); };
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  for (let n = 0; n < 300 && child.exitCode === null; n++) {
    const url = log.match(/http:\/\/(?:127\.0\.0\.1|localhost):\d+\/[^\s\x1b]+/)?.[0];
    if (!url) { await wait(100); continue; }
    const { host, origin } = new URL(url);
    port = new URL(url).port;
    return () => connect(url, host, origin);
  }
  throw Error('Local DSH did not start');
}
async function connect(url, host, origin) {
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  page.on('pageerror', error => errors.push(error.name));
  page.on('request', request => {
    if (request.frame() !== page.mainFrame()) errors.push('Unexpected frame request');
    if (['/api/session/prompt', '/api/session/selectModel', '/api/agentPresets/select'].includes(new URL(request.url()).pathname)) {
      errors.push('Unexpected write');
    }
  });
  page.on('console', message => {
    if (/slot entry crashed/.test(message.text())) errors.push('Slot crashed');
  });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    external++;
    return route.abort();
  });
  await page.routeWebSocket('**/*', socket => {
    const target = new URL(socket.url());
    if (target.protocol === 'ws:' && target.host === host) socket.connectToServer();
    else { external++; socket.close(); }
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  // The shell mounts an empty composer before initial Workspace restoration.
  // Only interact after the native selection has actually settled.
  await page.locator('[data-row-key^="session:"][aria-selected="true"]').first().waitFor();
  return page;
}

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, 'exit');
  child.kill('SIGTERM');
  await Promise.race([exit, wait(5000, undefined, { ref: false })]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await exit;
    throw Error('Test Host did not stop cleanly');
  }
}

const title = 'UI 分離の動作確認';
const fresh = new Set();
async function open(page, index = 0) {
  const row = page.locator('[data-row-key="session:' + roots[index] + '"]');
  await row.waitFor();
  if (await row.getAttribute('aria-selected') !== 'true') await row.click();
  await page.locator('[data-row-key="session:' + roots[index] + '"][aria-selected="true"]').waitFor();
  const pane = page.getByRole('region', { name: title });
  if (!await pane.isVisible()) {
    const entry = page.locator('[data-sidebar-right-guide-entry="tobkiri-ui-isolation-check"]');
    if (!await entry.isVisible()) await page.locator('[data-sidebar-right-expand]').click();
    await entry.click();
  }
  const button = name => pane.getByRole('button', { name, exact: true });
  await button('新しい枠で確認').waitFor();
  const frame = pane.locator('iframe');
  const mode = pane.getByRole('combobox', { name: '今回の操作' });
  const time = pane.getByRole('combobox', { name: '開始から自動停止まで' });
  const status = text => pane.getByRole('status').filter({ hasText: text }).waitFor({ timeout: 16000 });
  async function mount(expand = false) {
    assert.equal(await mode.inputValue(), 'view');
    if (expand) await mode.selectOption('expandOnce');
    await button('新しい枠で確認').click();
    await status('接続済み');
    const current = page.frames().find(f => f.url() === 'about:srcdoc');
    assert(current);
    const receipt = await current.evaluate(() => ({
      origin: self.origin, mount: document.querySelector('script').dataset.mount,
    }));
    assert.equal(receipt.origin, 'null');
    assert.match(receipt.mount, /^[0-9a-f]{32}$/);
    assert.equal(fresh.has(receipt.mount), false);
    fresh.add(receipt.mount);
    assert.equal(await frame.getAttribute('sandbox'), 'allow-scripts');
    assert.equal(await frame.getAttribute('height'), '168');
    assert.equal(await mode.isDisabled(), true);
    const resize = current.getByRole('button', { name: '枠を広げる' });
    assert.equal(await resize.isEnabled(), expand);
    if (expand) {
      await resize.focus();
      await resize.press('Enter');
      await status('使い切りました');
      assert.equal(await frame.getAttribute('height'), '224');
      assert.equal(await resize.isDisabled(), true);
    }
    return current;
  }
  async function stopped(current, expired = false, expanded = false) {
    if (!expired) await button('停止して破棄').click();
    await status(expired ? '期限切れ' : '停止しました');
    assert.equal(await frame.count(), 0);
    assert(current.isDetached());
    const text = await pane.innerText();
    assert(text.includes('直前の確認：' + (expanded ? '拡大を1回許可' : '表示のみ')));
    assert(text.includes('opaque origin（null）を確認 / 拡大 ' + Number(expanded) + '回 / 表示枠は破棄済み'));
    assert.equal(await mode.inputValue(), 'view');
  }
  assert.equal(await frame.count(), 0);
  assert(!(await pane.innerText()).includes('直前の確認：'));
  return { status, mount, stopped, time };
}
async function check() {
  const connect = await start();
  const page = await connect();
  const a = await open(page);
  await a.status('開始前');
  await a.stopped(await a.mount());
  await a.stopped(await a.mount(true), false, true);
  console.log('PASS built-in display-only sample and opt-in single keyboard resize; explicit stop detached both frames');
  await a.time.selectOption('10');
  await a.stopped(await a.mount(), true);
  console.log('PASS actual Web deadline (10s) detached a live frame, with no automatic remount');
  const fourth = await a.mount(true);
  const b = await open(page, 1);
  await b.status('開始前');
  assert(fourth.isDetached());
  await b.stopped(await b.mount());
  const restored = await open(page, 0);
  await restored.status('開始前');
  await page.close();
  await stop();
  console.log('PASS session change detached the previous frame and returning did not restart it');
  const restart = await (await start())();
  const after = await open(restart);
  await after.status('開始前');
  await after.stopped(await after.mount());
  assert.equal(fresh.size, 6);
  await restart.close();
  await stop();
  console.log('PASS clean restart; 6 frames reported opaque null with distinct mount IDs; ephemeral results cleared');
}
try {
  mkdirSync(work);
  mkdirSync(plugin);
  symlinkSync(modules, join(home, 'node_modules'), 'dir');
  for (const path of ['lib', 'package.json', 'cordis.patch.yml']) {
    cpSync(new URL('../' + path, import.meta.url), join(plugin, path), { recursive: true });
  }
  const add = spawnSync(process.execPath, [cli, 'plugin', '--profile', 'web', 'add', 'link:' + plugin,
    '--offline', '--ignore-scripts'], { env, cwd: work, timeout: 30000 });
  assert.equal(add.status, 0, 'Local offline plugin installation');
  writeFileSync(join(state, 'profiles/web/cordis.patch.yml'), JSON.stringify([
    { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
  ]));
  const source = {};
  for (const id of roots) source[id] = await seed(id);
  browser = await chromium.launch({ executablePath: resolve(process.argv[3]),
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  // Playwright's 'block' shim reads navigator.serviceWorker in every frame,
  // which itself throws in the opaque frame. Use an empty context and fail
  // on any registration instead of injecting code into the sample.
  context = await browser.newContext({ locale: 'ja-JP' });
  context.on('serviceworker', () => errors.push('Unexpected service worker'));
  await check();
  const { context: host, store } = await persistence();
  for (const id of roots) {
    const original = source[id];
    const reader = await store.open(id, 'read');
    const { events } = await reader.read();
    await reader.close();
    assert.deepEqual(events.slice(0, original.length), original);
    const added = events.slice(original.length);
    const changes = added.filter(e => !['session/end-seed', 'permission/preset', 'sandbox/mode', 'approval/policy'].includes(e.type));
    assert.deepEqual(changes.map(e => e.type), []);
  }
  await host.fiber.dispose();
  console.log('PASS native logs: only standard Web setup; no turn, model, preset, permission action or approval by the extension');
  assert.deepEqual(errors, []);
  assert.equal(external, 0);
  assert.equal(existsSync(env.BLOCKED_LOG), false);
  console.log('PASS no frame requests, browser exceptions or non-loopback app requests');
} catch (error) {
  console.error(String(error.message).replace(/https?:\/\/\S+/g, '<url>').slice(0, 1650));
  process.exitCode = 1;
} finally {
  await browser?.close();
  await stop();
  rmSync(home, { recursive: true, force: true });
}
