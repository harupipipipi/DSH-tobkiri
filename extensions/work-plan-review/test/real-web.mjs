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
const home = mkdtempSync(join(tmpdir(), 'work-plan-web-'));
const work = join(home, 'work');
const state = join(home, '.dsh');
const plugin = join(home, 'plugin');
const env = {
  PLAN_FIXTURE_DIR: home, PATH: process.env.PATH, HOME: home, DSH_HOME: state, LANG: 'ja_JP.UTF-8', NO_COLOR: '1',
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
const roots = ['synthetic-a', 'synthetic-b', 'synthetic-control', 'synthetic-goal'];
function fixture(id, time) {
  const events = [];
  function add(type, data) { events.push({ type, seq: events.length, time: time + events.length, data }); }
  add('turn/start', { turn: 1 });
  if (id === roots[0] || id === roots[3]) {
    add('goal/change', { kind: 'goal/change', version: 1, operation: 'create',
      goal: { id: 'goal-synthetic', revision: 1, objective: '合成ゴール初版', phase: 'active', maxGoalRounds: 8 },
      roundsStarted: 0, createdAt: time, updatedAt: time });
  }
  if (id === roots[0] || id === roots[1]) {
    add('todo/write', { todos: [
      { content: id === roots[0] ? '合成チェック初版' : '別会話専用', status: 'in_progress' },
      { content: '同名項目', status: 'pending' }, { content: '同名項目', status: 'completed' },
    ] });
  }
  if (id === roots[0]) {
    add('team/mode', { enabled: true });
    for (const n of [1, 2]) add('team/task', { version: 2, teamId: id,
      task: { id: 'task-' + n, revision: 1, subject: '合成分担' + n, description: 'SYNTHETIC_DESCRIPTION',
        status: 'pending', blockedBy: n === 1 ? [] : ['task-1'], writeScopes: ['SYNTHETIC_SCOPE'] } });
  }
  if (id === roots[2]) add('todo/write', { todos: [{ content: 'SYNTHETIC_PRIOR_TURN', status: 'pending' }] });
  add('turn/end', { turn: 1, reason: { kind: 'completed' } });
  if (id === roots[2]) {
    add('turn/start', { turn: 2 });
    add('turn/end', { turn: 2, reason: { kind: 'completed' } });
  }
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
      if (path.startsWith('/api/tobkiriWorkPlanReview/')) calls.push(path.split('/').at(-1));
      if (path === '/api/session/prompt') errors.push('Unexpected prompt');
    });
    page.on('console', message => {
      if (/slot entry crashed/.test(message.text())) errors.push('Slot crashed');
    });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        if (url.pathname === '/api/tobkiriWorkPlanReview/read') {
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

const title = '作業プランの照合';
async function check() {
  let page = await start();
  const pane = () => page.getByRole('region', { name: title });
  const button = () => pane().getByRole('button', { name: '現在のプランを読む' });
  async function open(id) {
    const before = calls.length;
    const row = page.locator('[data-row-key="session:' + id + '"]');
    await row.waitFor();
    if (await row.getAttribute('aria-selected') !== 'true') await row.click();
    await page.locator('[data-row-key="session:' + id + '"][aria-selected="true"]').waitFor();
    await page.locator('[data-sidebar-right-expand]').click();
    await page.locator('[data-sidebar-right-guide-entry="tobkiri-work-plan-review"]').click();
    await button().waitFor();
    assert.equal(await pane().locator('article,aside').count(), 0);
    assert.equal(calls.length, before, 'no automatic reads');
  }
  async function read() {
    await button().click();
    await pane().locator('article,[role=status]').first().waitFor();
    const s = await pane().innerText();
    assert(!s.includes('SYNTHETIC_'));
    assert(!s.includes('照合できません'), s);
    assert(s.includes('有効な予定：0 件'), s);
    return s;
  }
  async function judge(outcome, index) {
    await pane().getByLabel('対象', { exact: true }).selectOption(String(index));
    await pane().getByLabel('所見', { exact: true }).selectOption(outcome);
    await pane().getByLabel('判断理由・実際の状況').fill('SYNTHETIC_REASON');
    const submit = pane().getByRole('button', { name: '最新版と照合して表示' });
    if (outcome === 'progress' || outcome === 'drift') {
      assert(await submit.isDisabled());
      await pane().getByLabel('現行の成果物の版').fill('SYNTHETIC_v2');
      await pane().getByLabel('確認結果が対象にした版').fill('SYNTHETIC_v1');
      await pane().getByLabel('確認した根拠', { exact: false }).fill('SYNTHETIC_PROOF');
      assert(await pane().getByRole('checkbox').isDisabled());
      assert.equal(await pane().getByLabel('修正案').count(), 0);
      await pane().getByLabel('確認結果が対象にした版').fill('SYNTHETIC_v2');
      await pane().getByRole('checkbox').check();
      if (outcome === 'drift') await pane().getByLabel('修正案').fill('SYNTHETIC_FIX');
    }
    assert(await submit.isEnabled());
    await submit.click();
    await pane().locator('aside').waitFor();
    assert((await pane().innerText()).includes('SYNTHETIC_REASON'));
  }
  async function advance(i) {
    const prior = calls.length;
    writeFileSync(join(home, 'advance-' + i), '');
    const ack = join(home, 'result-' + i);
    for (let n = 0; n < 150 && !existsSync(ack); n++) await wait(50);
    assert(existsSync(ack), 'fixture operation ' + i);
    assert.equal(readFileSync(ack, 'utf8'), 'ok');
    await pane().getByText(/版の変更または期限切れ/).waitFor();
    assert.equal(await pane().locator('article,aside').count(), 0);
    assert(!(await pane().innerText()).includes('SYNTHETIC_'));
    assert.equal(calls.length, prior);
  }
  await open(roots[0]);
  let s = await read();
  assert(s.includes('合成ゴール初版') && s.includes('合成チェック初版') && s.includes('依存待ち'), s);
  assert(!s.includes('別会話専用'));
  console.log('PASS full Goal + Todo + Team + scheduled count snapshot from the official Web Host');
  assert.equal(packets[0].seal?.length, 64);
  await judge('progress', 1);
  await advance(0);
  s = await read();
  assert(s.includes('Goal v2') && s.includes('合成ゴール改訂') && !s.includes('合成ゴール初版'));
  console.log('PASS Goal.edit changed v1 to v2; prior manual opinion removed');
  await judge('drift', 0);
  await advance(1);
  s = await read();
  assert(s.includes('合成チェック次版') && !s.includes('合成チェック初版') && !s.includes('同名項目'));
  console.log('PASS official todo_write replaced the entire list; prior manual opinion removed');
  await judge('insufficient', 1);
  await advance(2);
  s = await read();
  assert(s.includes('task-1 v2') && s.includes('担当の記録：この会話'), s);
  console.log('PASS Team.updateTask claim changed owner and revision; prior manual opinion removed');
  await judge('progress', 2);
  await advance(3);
  s = await read();
  assert(s.includes('一時停止') && s.includes('Goal v3'));
  await pane().getByLabel('対象', { exact: true }).selectOption('0');
  await pane().locator('option[value=drift][disabled]').waitFor({ state: 'attached' });
  console.log('PASS Goal.pause removed the old result without resuming');
  await judge('insufficient', 0);
  await read();
  await pane().getByLabel('対象', { exact: true }).selectOption('0');
  await pane().getByLabel('所見', { exact: true }).selectOption('insufficient');
  await pane().getByLabel('判断理由・実際の状況').fill('SYNTHETIC_RACE');
  const beforeRace = calls.length;
  const ready = Promise.withResolvers(), release = Promise.withResolvers();
  holdRead = { ready: ready.resolve, wait: release.promise };
  // Delay the real successful reply. A native event must make even that
  // previously matching sample unusable, without waiting for its arrival.
  await pane().getByRole('button', { name: '最新版と照合して表示' }).click();
  try {
    await Promise.race([ready.promise, wait(5000, undefined, { ref: false })]);
    assert.equal(calls.length, beforeRace + 1);
    await advance(4);
  } finally {
    holdRead = undefined;
    release.resolve();
  }
  await wait(150);
  assert.equal(await pane().locator('article,aside').count(), 0);
  s = await read();
  assert(s.includes('Team · 無効'));
  await judge('insufficient', 0);
  const paused = packets.at(-1);
  console.log('PASS a delayed read captured before Team.setEnabled(false) cannot restore stale data');
  await open(roots[1]);
  s = await read();
  assert(s.includes('Goal なし') && s.includes('別会話専用') && !s.includes('合成'));
  await pane().getByLabel('対象', { exact: true }).selectOption('0');
  await pane().getByLabel('所見', { exact: true }).selectOption('waiting');
  assert((await pane().innerText()).includes('質問待ちを確認できません'));
  await pane().getByRole('button', { name: '表示と入力を破棄' }).click();
  assert.equal(await pane().locator('article,aside').count(), 0);
  await open(roots[2]);
  s = await read();
  assert(s.includes('どちらもないため') && !s.includes('別会話専用'));
  await open(roots[3]);
  s = await read();
  assert(s.includes('合成ゴール初版') && s.includes('Todo · 0 件'));
  console.log('PASS Todo-only, native turn/start clears Todo, Goal-only, invalid input-wait verdict, explicit discard');
  await page.close();
  await stop();
  page = await start();
  await open(roots[0]);
  await page.clock.install();
  s = await read();
  assert(s.includes('Goal v3') && s.includes('一時停止') && s.includes('合成チェック次版') && s.includes('task-1 v2'));
  assert(!s.includes('SYNTHETIC_REASON'));
  const restored = packets.at(-1);
  assert.notEqual(paused.seal, restored.seal);
  for (const key of ['goal', 'todos', 'team']) assert.deepEqual(paused[key], restored[key]);
  await judge('insufficient', 0);
  const before = calls.length;
  await page.clock.fastForward(121000);
  await pane().getByText(/期限切れ/).waitFor();
  assert.equal(await pane().locator('article,aside').count(), 0);
  assert.equal(calls.length, before);
  assert(calls.every(name => name === 'read'));
  console.log('PASS restart: latest sources only, no previous opinion, two-minute expiry, no automatic calls');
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
  const name = 'dsh-tobkiri-work-plan-web-fixture';
  writeFileSync(join(fixtureDir, 'package.json'), JSON.stringify({ name, version: '0.1.0', type: 'module',
    main: './index.mjs', engines: { dsh: '>=0.3.0-rc.1' }, dsh: { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' } } }));
  writeFileSync(join(fixtureDir, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: 'plan-test-fixture', name }] }]));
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
    assert.deepEqual(changes.map(e => e.type), id === roots[0] ? ['goal/change', 'todo/write', 'team/task', 'goal/change', 'team/mode'] : []);
  }
  await context.fiber.dispose();
  console.log('PASS native logs: only five fixture edits beyond standard Web setup; no new turn, model or approval');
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
