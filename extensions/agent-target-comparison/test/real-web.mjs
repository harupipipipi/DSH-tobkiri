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
const home = mkdtempSync(join(tmpdir(), 'target-web-'));
const work = join(home, 'work');
const state = join(home, '.dsh');
const plugin = join(home, 'plugin');
const env = {
  COMPARISON_TRACE: join(home, 'trace'), PATH: process.env.PATH, HOME: home, DSH_HOME: state, LANG: 'ja_JP.UTF-8', NO_COLOR: '1',
  DSH_TELEMETRY_DISABLED: '1', BLOCKED_LOG: join(home, 'blocked'),
  NODE_OPTIONS: '--import=' + new URL('./loopback.mjs', import.meta.url).href,
  npm_config_registry: 'http://127.0.0.1:1', npm_config_offline: 'true',
  npm_config_ignore_scripts: 'true', PNPM_DISABLE_SELF_UPDATE_CHECK: 'true', CI: '1',
};
let browser, child, external = 0;
const errors = [];

const calls = [];
const packets = [];
let holdRead;
const roots = ['synthetic-a', 'synthetic-b'];
const trace = () => readFileSync(env.COMPARISON_TRACE, 'utf8').trim().split('\n');
function fixture(id, time) {
  const events = [];
  function add(type, data) { events.push({ type, seq: events.length, time: time + events.length, data }); }
  const model = id === roots[0] ? 'standard' : 'chat';
  add('agent-preset/selected', { agentPreset: model });
  add('model/selection', { provider: 'fixture-34', model });
  add('turn/start', { turn: 1 });
  add('todo/write', { todos: [{ content: 'SYNTHETIC_PRIVATE_CONTENT', status: 'pending' }] });
  add('turn/end', { turn: 1, reason: { kind: 'completed' } });
  add('session/title', { title: id, messageSeqs: [], source: { kind: 'user' } });
  return events;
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
  child = spawn(process.execPath, [cli, 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'],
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
    const page = await browser.newPage({ locale: 'ja-JP', serviceWorkers: 'block' });
    page.setDefaultTimeout(9000);
    page.on('pageerror', error => errors.push(error.name));
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/api/tobkiriAgentTargetComparison/')) calls.push(path.split('/').at(-1));
      if (['/api/session/prompt', '/api/session/selectModel', '/api/agentPresets/select'].includes(path)) errors.push('Unexpected write');
    });
    page.on('console', message => {
      if (/slot entry crashed/.test(message.text())) errors.push('Slot crashed');
    });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        if (url.pathname === '/api/tobkiriAgentTargetComparison/read') {
          const response = await route.fetch({ maxRedirects: 0 });
          const body = await response.text();
          if (!response.ok()) errors.push('Host read failed');
          if (body.includes('SYNTHETIC_') || /SYNTHETIC_|合成|手動|入力内容|別会話|同名/.test(route.request().postData() ?? '')) {
            errors.push('Unexpected content in extension traffic');
          }
          const packet = JSON.parse(body).result;
          if (packet.ok !== true) errors.push('Host read was rejected');
          packets.push(packet.value);
          if (holdRead) { holdRead.ready(); await holdRead.wait; }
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
  throw Error('DSH did not start locally');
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

const title = '@agent 候補を比較';
async function check() {
  let page = await start();
  const pane = () => page.getByRole('region', { name: title });
  const choose = () => pane().getByRole('combobox');
  const compare = () => pane().getByRole('button', { name: '同じ候補を再照合' });
  const report = () => pane().getByRole('article');
  const option = () => page.locator('[data-model-menu-pane="dsh-tobkiri-agent-target-comparison"]');
  const current = model => page.locator('button[aria-haspopup="menu"] [data-provider-id="fixture-34"][data-model-id="' + model + '"]').first();
  const draft = () => page.locator('[data-conversation-variant=main] [data-composer-input=true][contenteditable=true]').filter({ visible: true });
  async function open(index, compose = false) {
    const before = calls.length;
    const id = roots[index];
    const row = page.locator('[data-row-key="session:' + id + '"]');
    await row.waitFor();
    if (await row.getAttribute('aria-selected') !== 'true') await row.click();
    await page.locator('[data-row-key="session:' + id + '"][aria-selected="true"]').waitFor();
    if (compose) await draft().fill('SYNTHETIC_DRAFT');
    await current(index === 0 ? 'standard' : 'chat').click();
    await option().click();
    await pane().waitFor();
    assert.equal(calls.length, before, 'no extension read before opt-in');
    await page.locator('[data-model-menu][aria-busy="false"]').waitFor();
    const preRead = trace();
    await pane().getByRole('button', { name: '候補一覧を読む' }).click();
    await pane().locator('select,[role=status]').last().waitFor();
    await choose().waitFor();
    const names = await choose().locator('option').allTextContents();
    for (const name of ['standard', 'chat', 'ptc', 'counter']) assert(names.includes('@agent ' + name), names.join(','));
    assert.equal(calls.length, before + 1);
    assert.deepEqual(trace(), preRead, 'no activation or provider change while listing candidates');
    assert.equal(await report().count(), 0);
  }
  async function select(id) {
    await choose().selectOption(id);
    await report().waitFor();
    const r = packets.at(-1);
    assert.equal(r.kind, 'comparison');
    assert.deepEqual(r.target, { kind: 'preset', id });
    const text = await pane().innerText();
    assert(text.includes('権限差：不明') && text.includes('呼び出し不可'));
    return r;
  }
  async function close() {
    if (!await pane().evaluate(el => el.contains(document.activeElement))) throw Error('lost focus before Escape');
    await page.keyboard.press('Escape');
    await option().waitFor();
    await page.keyboard.press('Escape');
    await pane().waitFor({ state: 'detached' });
  }
  await open(0, true);
  const initial = trace();
  assert.equal(initial.filter(v => v === 'candidate-apply').length, 1);
  assert.equal(initial.filter(v => v === 'provider-apply').length, 1);
  const same = await select('standard');
  assert.deepEqual(same.model, { kind: 'model', provider: 'fixture-34', id: 'standard' });
  assert.equal(same.active.id, 'standard');
  assert.equal(same.from, same.to);
  assert.equal(same.here, 'both');
  assert.equal(same.there, 'both');
  assert((await report().innerText()).includes('同じIDでも別の対象'));
  const chat = await select('chat');
  assert.equal(chat.there, null);
  assert(chat.removed.names.includes('workflow'));
  assert(chat.removed.names.includes('ask_user_question'));
  assert.notEqual(chat.from, chat.to);
  const ptc = await select('ptc');
  assert.equal(ptc.there, null);
  assert(ptc.added.names.includes('run_code'));
  const counter = await select('counter');
  const requestCount = calls.length;
  await page.keyboard.press('Tab');
  assert(await compare().evaluate(el => document.activeElement === el));
  await page.keyboard.press('Enter');
  await report().waitFor();
  assert.equal(calls.length, requestCount + 1);
  assert.deepEqual(packets.at(-1), counter);
  assert.deepEqual(trace(), initial, 'no activation, Agent, provider or model activity during comparison');
  console.log('PASS typed collision, foreground/job fields, chat vs standard, PTC direct names, stable retained generation');
  console.log('PASS monitored before + after: candidate apply 1→1, provider apply 1→1, no new Agent or adapter activity');
  await close();
  assert.equal(await draft().innerText(), 'SYNTHETIC_DRAFT');
  await current('standard').click();
  await option().waitFor();
  const menu = page.locator('[data-model-menu]');
  await menu.getByRole('menuitem').first().click();
  const native = menu.locator('[data-provider-id="fixture-34"][data-model-id]');
  await native.first().waitFor();
  assert.deepEqual((await native.evaluateAll(items => items.map(el => el.dataset.modelId))).sort(), ['chat', 'standard']);
  assert.equal(await menu.getByText(/@agent/).count(), 0);
  await page.keyboard.press('Escape');
  await option().waitFor();
  await page.keyboard.press('Escape');
  console.log('PASS standard model list contains only original fixture models, no Agent rows');
  await open(1);
  const reverse = await select('standard');
  assert.equal(reverse.model.id, 'chat');
  assert.equal(reverse.active.id, 'chat');
  assert.equal(reverse.here, null);
  assert.equal(reverse.there, 'both');
  assert(reverse.added.names.includes('workflow'));
  assert.equal(reverse.to, same.to);
  assert.equal(reverse.from, chat.to);
  assert.equal(await pane().evaluate(el => el.scrollWidth <= el.clientWidth && el.clientHeight > 60), true);
  assert.equal(await report().getByText(/同じIDでも/).count(), 0);
  console.log('PASS preserved unsent native draft, keyboard controls, two distinct scopes, no horizontal overflow');
  let ready, release;
  const accepted = new Promise(resolve => { ready = resolve; });
  holdRead = { ready, wait: new Promise(resolve => { release = resolve; }) };
  await compare().click();
  await Promise.race([accepted, wait(5000, undefined, { ref: false }).then(() => { throw Error('No read'); })]);
  await close();
  holdRead = undefined;
  release();
  await open(0);
  assert.equal(await report().count(), 0);
  await page.close();
  await stop();
  page = await start();
  await page.clock.install();
  await open(0);
  const again = await select('standard');
  assert.deepEqual(again.model, same.model);
  assert.equal(again.here, same.here);
  assert.notEqual(again.to, same.to);
  const before = calls.length;
  assert.equal(trace().filter(v => v === 'candidate-apply').length, 2);
  assert.equal(trace().filter(v => v === 'provider-apply').length, 2);
  await page.clock.fastForward(121000);
  await pane().getByText(/期限切れ/).waitFor();
  assert.equal(await report().count(), 0);
  assert.equal(calls.length, before);
  assert(calls.every(name => name === 'read'));
  assert(!trace().some(s => s === 'agent-running' || s === 'stream'));
  console.log('PASS late reply discarded, restart restores native selection with fresh generation, two-minute expiry');
  await page.close();
  await stop();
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
  const fixtureDir = join(home, 'fixture');
  mkdirSync(fixtureDir);
  cpSync(new URL('./fixture.mjs', import.meta.url), join(fixtureDir, 'index.mjs'));
  const name = 'dsh-tobkiri-target-web-fixture';
  writeFileSync(join(fixtureDir, 'package.json'), JSON.stringify({ name, version: '0.1.0', type: 'module',
    main: './index.mjs', engines: { dsh: '>=0.3.0-rc.1' }, dsh: { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' } } }));
  writeFileSync(join(fixtureDir, 'cordis.patch.yml'), JSON.stringify([{ insert: [
    { id: 'comparison-catalog-fixture', name },
    { id: 'preset-counter', name: '@deepseek-ai/dsh-agent-preset', config: {
      id: 'counter', description: 'SYNTHETIC_PRIVATE_DESCRIPTION',
      plugins: [{ id: 'counter-active', name }, { id: 'counter-disabled', name, disabled: true }],
    } },
  ] }]));
  const installed = spawnSync(process.execPath, [cli, 'plugin', '--profile', 'web', 'add', 'link:' + fixtureDir,
    '--offline', '--ignore-scripts'], { env, cwd: work, timeout: 30000 });
  assert.equal(installed.status, 0, 'Local fixture installation');
  writeFileSync(join(state, 'profiles/web/cordis.patch.yml'), JSON.stringify([
    { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
  ]));
  const source = {};
  for (const id of roots) source[id] = await seed(id);
  browser = await chromium.launch({ executablePath: resolve(process.argv[3]),
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  await check();
  const { context, store } = await persistence();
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
  await context.fiber.dispose();
  console.log('PASS native logs: only standard Web setup; no turn, model, preset, permission action or approval by the extension');
  assert.deepEqual(errors, []);
  assert.equal(external, 0);
  assert.equal(existsSync(env.BLOCKED_LOG), false);
  console.log('PASS no browser exceptions or non-loopback app requests');
} catch (error) {
  console.error(String(error.message).replace(/https?:\/\/\S+/g, '<url>').slice(0, 1650));
  process.exitCode = 1;
} finally {
  await browser?.close();
  await stop();
  rmSync(home, { recursive: true, force: true });
}
