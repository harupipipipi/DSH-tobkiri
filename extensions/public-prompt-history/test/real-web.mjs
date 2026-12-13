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
const home = mkdtempSync(join(tmpdir(), 'prompt-history-'));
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

const calls = [];
const packets = [];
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
  // Observe only counts of this extension's two key shapes. Do not
  // capture keys, records or reads from other databases.
  await page.addInitScript(() => {
    window.testReads = { metadata: 0, body: 0 };
    const previous = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key) {
      if (this.transaction.db.name === 'dsh-tobkiri-public-prompt-history') {
        window.testReads[Array.isArray(key) ? 'body' : 'metadata']++;
      }
      return previous.call(this, key);
    };
  });
  page.on('pageerror', error => errors.push(error.name));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/not-loaded' || /SYNTHETIC_(0|FORMAT|CONCURRENT)/.test(request.url() + (request.postData() ?? ''))) {
      errors.push('Unexpected draft request');
    }
    if (path.startsWith('/api/tobkiriPublicPromptHistory/')) calls.push(path.split('/').at(-1));
    if (['/api/session/prompt', '/api/session/selectModel', '/api/agentPresets/select'].includes(path)) errors.push('Unexpected write');
  });
  page.on('websocket', socket => socket.on('framesent', ({ payload }) => {
    if (/SYNTHETIC_(0|FORMAT|CONCURRENT)/.test(String(payload))) errors.push('Unexpected draft frame');
  }));
  page.on('console', message => {
    if (/slot entry crashed/.test(message.text())) errors.push('Slot crashed');
  });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) {
      if (url.pathname === '/api/tobkiriPublicPromptHistory/scope') {
        const response = await route.fetch({ maxRedirects: 0 });
        const body = await response.text();
        if (!response.ok()) errors.push('Scope failed');
        if (body.includes('SYNTHETIC_') || /SYNTHETIC_/.test(route.request().postData() ?? '')) {
          errors.push('Unexpected content in extension traffic');
        }
        const packet = JSON.parse(body).result;
        if (packet.ok !== true) errors.push('Scope was rejected');
        packets.push(packet.value);
        return route.fulfill({ response });
      }
      return route.continue();
    }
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

const title = '公開用プロンプトの版比較';
const first = 'SYNTHETIC_01\n{{題名}}\n<img src="/not-loaded">';
const second = 'SYNTHETIC_02\n{{題名}}\n<img src="/not-loaded">';
const extra = 'SYNTHETIC_FORMAT';
const unsent = 'SYNTHETIC_UNSENT';
const third = 'SYNTHETIC_CONCURRENT';

async function open(page, index = 0) {
  const before = calls.length;
  const row = page.locator('[data-row-key="session:' + roots[index] + '"]');
  await row.waitFor();
  if (await row.getAttribute('aria-selected') !== 'true') await row.click();
  await page.locator('[data-row-key="session:' + roots[index] + '"][aria-selected="true"]').waitFor();
  const pane = page.getByRole('region', { name: title });
  if (!await pane.isVisible()) {
    const entry = page.locator('[data-sidebar-right-guide-entry="tobkiri-public-prompt-history"]');
    if (!await entry.isVisible()) await page.locator('[data-sidebar-right-expand]').click();
    await entry.click();
  }
  const button = name => pane.getByRole('button', { name, exact: true });
  const field = name => pane.getByRole('textbox', { name, exact: true });
  const task = field('依頼'), format = field('出力条件（任意）'), preview = field('草稿のプレビュー');
  await button('この会話の版一覧を開く').waitFor();
  assert.equal(calls.length, before, 'panel must not auto-open storage');
  await button('この会話の版一覧を開く').click();
  await task.waitFor();
  assert((await pane.innerText()).includes('プロファイル：web'));
  assert((await pane.innerText()).includes('応答に使われた版：不明'));
  assert.equal(await task.inputValue(), '');
  assert.equal(await pane.locator('article').count(), 0);
  assert.equal(calls.length, before + 1);
  assert.deepEqual(await page.evaluate(() => window.testReads), { metadata: 1, body: 0 });
  async function select(n) {
    await pane.getByRole('combobox').selectOption(String(n));
    await field('保存版 v' + n).waitFor();
  }
  async function save() {
    await button('保存内容を確認').click();
    assert(await button('この版を保存').isDisabled());
    await pane.getByRole('checkbox').check();
    await button('この版を保存').click();
  }
  async function reloadList() {
    await button('履歴を再照合').click();
    await pane.getByRole('status').filter({ hasText: /^$/ }).waitFor({ state: 'attached' });
  }
  return { page, pane, button, field, task, format, preview, select, save, reloadList,
    saved: n => pane.getByText('このブラウザに v' + n + ' を保存しました。').waitFor(),
    conflict: () => pane.getByText(/版の競合/).waitFor(),
    count: n => pane.getByText('保存版 ' + n + ' / 96', { exact: true }).waitFor(),
  };
}

async function check() {
  let newPage = await start();
  const page = await newPage();
  const editor = page.locator('[data-conversation-variant=main] [data-composer-input=true][contenteditable=true]').filter({ visible: true });
  const a = await open(page);
  await editor.fill(unsent);
  const b = await open(await newPage());
  await a.count(0);
  await b.count(0);
  const before = calls.length;
  await a.task.fill(first);
  await a.format.fill(extra);
  assert.equal(await a.preview.inputValue(), first + '\n\n' + extra);
  assert.equal(await a.pane.locator('img').count(), 0);
  await a.button('保存内容を確認').click();
  await a.button('取り消す').click();
  assert.equal(calls.length, before, 'no requests on draft modification, preview or cancellation');
  await a.save();
  await a.saved(1);
  await b.task.fill(third);
  await b.save();
  await b.conflict();
  assert.equal(await b.task.inputValue(), third);
  await b.reloadList();
  await b.count(1);
  await b.select(1);
  assert.equal(await b.field('保存版 v1').inputValue(), first + '\n\n' + extra);
  console.log('PASS isolated drafts, literal preview, owner confirmation, first-create conflict and unsaved text retained');

  await a.task.fill(second);
  assert.equal(await a.pane.locator('[data-edit=remove]').first().innerText(), '- SYNTHETIC_01');
  assert.equal(await a.pane.locator('[data-edit=add]').first().innerText(), '+ SYNTHETIC_02');
  await a.save();
  await a.saved(2);
  await b.save();
  await b.conflict();
  await b.reloadList();
  await b.count(2);
  await b.select(1);
  assert(await b.button('保存内容を確認').isDisabled());
  await b.button('この版の復元を確認').click();
  await b.button('取り消す').click();
  assert.equal(await b.task.inputValue(), third);
  await b.button('この版の復元を確認').click();
  await a.task.fill('SYNTHETIC_03');
  await a.save();
  await a.saved(3);
  await b.button('草稿だけを置き換える').click();
  await b.conflict();
  assert.equal(await b.task.inputValue(), third);
  console.log('PASS LCS diff; stale save and stale restore both denied after actual second-tab edits');

  await b.reloadList();
  await b.count(3);
  await b.select(1);
  await b.button('この版の復元を確認').click();
  await b.button('草稿だけを置き換える').click();
  await b.pane.getByText(/v1 を草稿に復元/).waitFor();
  assert.equal(await b.task.inputValue(), first);
  await b.count(3);
  await b.select(3);
  await b.save();
  await b.saved(4);
  assert((await b.pane.getByRole('combobox').locator('option').allTextContents()).some(v => /v4 最新 · v1 から復元/.test(v)));
  assert.equal(await editor.innerText(), unsent);
  console.log('PASS prior version restored only to panel; separate confirmation appends v4 from v1, native draft untouched');
  await b.page.close();
  await page.close();
  const alt = await open(await newPage(), 1);
  await alt.count(0);
  assert(!((await alt.pane.innerText()).includes('SYNTHETIC_')));
  const competitor = await open(await newPage(), 1);
  await alt.task.fill(first);
  await competitor.task.fill(second);
  await Promise.all([alt.save(), competitor.save()]);
  for (const { pane } of [alt, competitor]) await pane.getByText(/版の競合|v1 を保存しました/).waitFor();
  const messages = await Promise.all([alt, competitor].map(({ pane }) => pane.getByRole('status').innerText()));
  assert.equal(messages.filter(t => t.includes('v1 を保存しました')).length, 1);
  assert.equal(messages.filter(t => t.includes('版の競合')).length, 1);
  console.log('PASS simultaneous saves: exactly one commit and one conflict across tabs');
  await alt.page.close();
  await competitor.page.close();
  await stop();
  newPage = await start();
  const c = await open(await newPage());
  await c.count(4);
  assert.equal(await c.preview.inputValue(), '');
  await c.select(4);
  assert.equal(await c.field('保存版 v4').inputValue(), first + '\n\n' + extra);
  await c.page.clock.install();
  await c.button('この版の復元を確認').click();
  await c.page.clock.fastForward(61000);
  await c.pane.getByText(/期限が切れました/).waitFor();
  assert.equal(await c.task.inputValue(), '');
  const counts = await c.page.evaluate(() => window.testReads);
  assert.deepEqual(counts, { metadata: 2, body: 1 });
  await c.task.fill(third);
  await c.button('この版の復元を確認').click();
  // Corrupt just the fourth synthetic version while keeping the head
  // metadata intact. The reviewed preview must not silently change.
  await c.page.evaluate(key => new Promise((resolve, reject) => {
    const r = indexedDB.open('dsh-tobkiri-public-prompt-history', 1);
    r.onerror = () => reject(Error('Fixture failed'));
    r.onsuccess = () => {
      const db = r.result;
      const tx = db.transaction('entries', 'readwrite');
      tx.onabort = () => { db.close(); reject(Error('Fixture failed')); };
      tx.oncomplete = () => { db.close(); resolve(); };
      const table = tx.objectStore('entries');
      const index = table.get(key);
      index.onsuccess = () => table.put({ task: 'SYNTHETIC_04', format: '' }, [key, index.result[3].id]);
    };
  }), packets.at(-1).key);
  await c.button('草稿だけを置き換える').click();
  await c.conflict();
  assert.equal(await c.task.inputValue(), third);
  await c.reloadList();
  await c.pane.getByRole('combobox').selectOption('4');
  await c.conflict();
  assert.equal(await c.pane.locator('article').count(), 0);
  assert(!((await c.pane.innerText()).includes('SYNTHETIC_04')));
  console.log('PASS metadata-only open; one explicit version read; modified body rejected at restore and preview');
  await c.page.close();
  await stop();
  assert(calls.every(name => name === 'scope'));
  assert(packets.every(r => r && r.profile === 'web' && /^[0-9a-f]{64}$/.test(r.key) && Object.keys(r).length === 2));
  console.log('PASS other session initially empty; same-origin Host restart retains v1–v4, no auto-load, confirmation expires');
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
  console.log('PASS no draft markers in HTTP/WS requests, browser exceptions or non-loopback app requests');
} catch (error) {
  console.error(String(error.message).replace(/https?:\/\/\S+/g, '<url>').slice(0, 1650));
  process.exitCode = 1;
} finally {
  await browser?.close();
  await stop();
  rmSync(home, { recursive: true, force: true });
}
