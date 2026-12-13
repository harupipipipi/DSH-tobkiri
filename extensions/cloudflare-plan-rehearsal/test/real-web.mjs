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
const home = mkdtempSync(join(tmpdir(), 'worker-plan-'));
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
    if (url.origin === origin && url.pathname === '/api/tobkiriCloudflareRehearsal/review') {
      const body = route.request().postDataJSON()?.payload?.args;
      const input = body?.input;
      if (!input || Object.keys(body).length !== 1 || JSON.stringify(input).includes('synthetic-')) {
        errors.push('Unexpected payload fields: ' + Object.keys(body || {}).join(','));
        return route.abort();
      }
      calls.push(input.type);
      if (loseReply && input.type === 'confirm') {
        loseReply = false;
        const completed = await route.fetch({ maxRedirects: 0 });
        if (!completed.ok()) errors.push('Expected completed response');
        return route.abort();
      }
    }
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

const title = 'Cloudflare 計画の予行';
const calls = [];
let loseReply = false;
async function open(page, index = 0) {
  const row = page.locator('[data-row-key="session:' + roots[index] + '"]');
  await row.waitFor();
  if (await row.getAttribute('aria-selected') !== 'true') await row.click();
  await page.locator('[data-row-key="session:' + roots[index] + '"][aria-selected="true"]').waitFor();
  const pane = page.getByRole('region', { name: title });
  if (!await pane.isVisible()) {
    const entry = page.locator('[data-sidebar-right-guide-entry="tobkiri-cloudflare-rehearsal"]');
    if (!await entry.isVisible()) await page.locator('[data-sidebar-right-expand]').click();
    await entry.click();
  }
  const button = name => pane.getByRole('button', { name, exact: true });
  const load = () => button('状態と結果票を確認').click();
  const pick = async name => {
    await pane.getByRole('combobox', { name: '演習を選択' }).selectOption(name);
    await load();
  };
  const status = name => pane.getByRole('status').filter({ hasText: name }).waitFor();
  const receipt = name => pane.locator('summary').filter({ hasText: name }).waitFor();
  const absent = async name => assert.equal(await button(name).count(), 0);
  const prepare = async (name = '作成') => {
    await button(name + '計画を表示').click();
    const article = pane.locator('article');
    await article.waitFor();
    assert(await button(name + 'を模擬する').isDisabled());
    const text = await article.innerText();
    assert(text.includes('demo-A') && text.includes('demo-install') && text.includes('demo-id-') && text.includes('実際の料金は未確認'));
    const hash = text.match(/計画 SHA-256：([a-f0-9]{64})/)[1];
    return hash;
  };
  const confirm = async (name = '作成') => {
    await pane.getByRole('checkbox').check();
    await button(name + 'を模擬する').click();
    await pane.locator('article').waitFor({ state: 'detached' });
  };
  const verify = async (name, hash) => {
    const details = pane.locator('details').filter({ hasText: name });
    await details.locator('summary').click();
    assert((await details.innerText()).includes(hash));
  };
  await button('状態と結果票を確認').waitFor();
  return { button, load, status, receipt, absent, prepare, confirm, verify, pick, pane };
}
async function check() {
  const connect = await start(), page = await connect(), a = await open(page);
  assert.equal(calls.length, 0);
  await a.load();
  await a.status('未作成');
  const first = await a.prepare();
  await a.button('計画を取り消す').click();
  await a.status('計画を取り消しました');
  assert.equal(await a.pane.locator('details').count(), 0);
  const second = await a.prepare();
  assert.notEqual(first, second);
  const other = await connect(), b = await open(other);
  await b.load();
  const final = await b.prepare();
  assert.notEqual(second, final);
  await a.confirm();
  await a.status('計画が古い');
  await b.confirm();
  await b.status('稼働中');
  await b.verify('作成：合成資源と一致', final);
  console.log('PASS no automatic read; cancel, unchecked confirm disabled and stale parallel preview rejected; plan SHA-256 matches receipt');
  const stopHash = await b.prepare('停止');
  loseReply = true;
  const count = calls.length;
  await b.confirm('停止');
  await b.pane.getByRole('alert').waitFor();
  assert.equal(loseReply, false);
  await b.load();
  await b.status('停止済み');
  assert.deepEqual(calls.slice(count), ['confirm', 'read']);
  await b.verify('停止：合成資源と一致', stopHash);
  await b.absent('作成計画を表示');
  await other.close();
  console.log('PASS lost local HTTP response after simulated stop: explicit read recovered the exact receipt without resubmission');
  await a.pick('foreign');
  await a.status('所有または版が一致しません');
  await a.absent('作成計画を表示');
  await a.absent('停止計画を表示');
  await a.pick('refused');
  await a.prepare();
  await a.confirm();
  await a.receipt('作成：拒否・変更なし');
  await a.status('未作成');
  await a.prepare();
  await a.confirm();
  await a.status('稼働中');
  console.log('PASS foreign selection has no action; a rejected fixture remains absent until a new manual plan');
  await a.pick('missing');
  const unknownHash = await a.prepare();
  await a.confirm();
  await a.status('結果不明');
  await a.absent('作成計画を表示');
  await a.absent('停止計画を表示');
  await page.close();
  await stop();
  const next = await (await start())(), c = await open(next, 1);
  await c.load();
  await c.status('停止済み');
  await c.verify('停止：合成資源と一致', stopHash);
  await c.pick('missing');
  await c.status('結果不明');
  await c.absent('作成計画を表示');
  await c.button('再実行せずに照合').click();
  await c.status('稼働中');
  await c.verify('作成：後から合成資源と一致', unknownHash);
  const unknownStop = await c.prepare('停止');
  await c.confirm('停止');
  await c.status('結果不明');
  await c.absent('停止計画を表示');
  await c.button('再実行せずに照合').click();
  await c.status('停止済み');
  await c.verify('停止：後から合成資源と一致', unknownStop);
  assert.equal(calls.filter(x => x === 'check').length, 2);
  await next.close();
  await stop();
  console.log('PASS real Host restart, second synthetic session: persisted unknown create and stop reconciled under original operation IDs');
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
  context = await browser.newContext({ locale: 'ja-JP', serviceWorkers: 'block' });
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
  console.log('PASS no session ID in rehearsal payloads, browser exceptions or non-loopback app requests');
} catch (error) {
  console.error(errors.join(','));
  console.error(String(error.message).replace(/https?:\/\/\S+/g, '<url>').slice(0, 1650));
  process.exitCode = 1;
} finally {
  await browser?.close();
  await stop();
  rmSync(home, { recursive: true, force: true });
}
