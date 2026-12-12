// Opt-in integration test. No existing profile, account or conversation is used.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
const home = mkdtempSync(join(tmpdir(), 'phase-review-web-'));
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
let browser, child, external = 0;
const errors = [];

const calls = [];
let loseNext = false;
const roots = ['synthetic-a', 'synthetic-b'];
function fixture(id, time) {
  return [
    { type: 'turn/start', seq: 0, time, data: { turn: 1 } },
    { type: 'turn/end', seq: 1, time: time + 2, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'session/title', seq: 2, time: time + 5, data: { title: id, messageSeqs: [], source: { kind: 'user' } } },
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
      if (path.startsWith('/api/tobkiriPhaseReviewRuns/')) calls.push(path.split('/').at(-1));
      if (path === '/api/session/prompt') errors.push('Unexpected prompt');
    });
    page.on('console', message => {
      if (/slot entry crashed/.test(message.text())) errors.push('Slot crashed');
    });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        if (loseNext && url.pathname === '/api/tobkiriPhaseReviewRuns/append') {
          loseNext = false;
          // The real Host commits; only delivery of its reply is lost.
          const response = await route.fetch({ maxRedirects: 0 });
          if (!response.ok()) errors.push('Expected a committed request');
          return route.abort();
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

const title = '段階ごとの検討';
const goal = '合成の市場案を検討する';
const invalid = '{"summary":';
const issue = '合成回答の末尾がない';
const first = '市場の分岐で目印を見せる';
async function check() {
  let page;
  const pane = () => page.getByRole('region', { name: title });
  const button = name => pane().getByRole('button', { name, exact: true });
  const field = name => pane().getByRole('textbox', { name, exact: true });
  const text = value => pane().getByText(value, { exact: true });
  const set = (name, value) => field(name).fill(value);
  const click = async name => { await button(name).click(); };
  const expectText = async value => {
    await page.waitForFunction(s => document.querySelector('.tk-phase-review')?.innerText.includes(s), value);
  };
  async function select(id) {
    const row = page.locator('[data-row-key="session:' + id + '"]');
    await row.waitFor();
    if (await row.getAttribute('aria-selected') !== 'true') await row.click();
    await page.locator('[data-row-key="session:' + id + '"][aria-selected="true"]').waitFor();
  }
  async function open() {
    await page.locator('[data-sidebar-right-expand]').click();
    await page.locator('[data-sidebar-right-guide-entry="tobkiri-phase-review-runs"]').click();
    await pane().waitFor();
    assert.equal(await field('新しい検討の目標').inputValue(), '');
    assert.equal(await pane().locator('article').count(), 1);
    assert(!(await pane().innerText()).includes(goal));
  }
  async function restore() {
    await click('保存した検討を選ぶ');
    await text(goal).waitFor();
    await click('復元する');
    await expectText('次の段階はまだ進めていません。');
  }
  async function launch() {
    const count = calls.length;
    page = await start();
    await select(roots[0]);
    await open();
    assert.equal(calls.length, count, 'no automatic requests on startup or tab open');
  }
  await launch();
  await click('保存した検討を選ぶ');
  await expectText('保存した検討はありません。');
  await set('新しい検討の目標', goal);
  await click('検討を作成');
  await expectText('次の段階：目標の具体化');
  const id = (await pane().innerText()).match(/Run ID: ([\da-f-]{36})/)[1];
  const path = join(state, 'storages', 'tobkiri_phase_review_runs', 'runs', id + '.json');
  const diskState = () => [readFileSync(path), statSync(path, { bigint: true }).mtimeNs];
  await set('この段階の入力', 'テスト目標');
  await set('内容・理由', first);
  await set('トークン数', '0');
  await set('費用（百万分の1米ドル）', '3750');
  await button('この一段階だけ記録して進む').dblclick();
  await expectText('次の段階：手段の確認');
  await expectText('版 1');
  assert.equal(await pane().locator('details').count(), 1);
  await pane().getByRole('combobox').selectOption('returned');
  await set('この段階の入力', issue);
  await set('受取原文', invalid);
  await set('トークン数', '34');
  await click('原文を修正待ちとして保存');
  await expectText('修正待ち：手段の確認');
  await expectText('トークン 34 / 費用 $0.003750 ＋ 不明 1 件');
  console.log('PASS one explicit stage despite double click; completed malformed reply retained with known and unknown usage');
  await select(roots[1]);
  await open();
  await click('保存した検討を選ぶ');
  await expectText('保存した検討はありません。');
  await page.close();
  await stop();
  const storage = diskState();
  const count = calls.length;
  await launch();
  await restore();
  assert.deepEqual(calls.slice(count), ['list', 'restore']);
  assert.deepEqual(diskState(), storage, 'restore must not rewrite a checkpoint');
  await expectText(id);
  await expectText('修正待ち：手段の確認');
  await expectText('版 2');
  await pane().locator('summary').first().click();
  await expectText(first);
  await pane().locator('summary').nth(1).click();
  await expectText(issue);
  await expectText(invalid);
  assert.equal(await field('この段階の入力').count(), 0);
  await set('補正内容', '平面の合成資料だけで確認');
  const before = calls.length;
  loseNext = true;
  await click('補正だけを保存');
  await pane().getByRole('alert').waitFor();
  assert.equal(await button('補正だけを保存').count(), 0);
  await click('保存状態を復元');
  await expectText('前回の受付番号を確認しました。再送はしていません。');
  assert.deepEqual(calls.slice(before), ['append', 'restore']);
  console.log('PASS lost post-commit reply reconciled by receipt, no retry');
  await expectText('次の段階：計画');
  await expectText('トークン 34 / 費用 $0.003750 ＋ 不明 1 件');
  console.log('PASS Host restart on a new port, same immutable inputs, run and usage; another Session empty; correction linked without another attempt');
  await pane().getByRole('combobox').selectOption('failed');
  await set('この段階の入力', '合成計画');
  await set('内容・理由', '仮の入力不足');
  await click('失敗を記録');
  await expectText('失敗・再記録待ち：計画');
  await pane().getByRole('combobox').selectOption('unknown');
  await set('この段階の入力', '受領結果が返らない状況を想定');
  await set('内容・理由', '合成レシートを確認中');
  await click('結果不明として保留');
  await expectText('確認待ち。');
  assert.equal(await pane().getByRole('textbox').count(), 0);
  await page.close();
  await stop();
  await launch();
  await restore();
  await expectText(id);
  await expectText('確認待ち。');
  await expectText('版 5');
  assert.equal(await pane().getByRole('textbox').count(), 0);
  assert.equal(await pane().locator('details').count(), 5);
  console.log('PASS failed stage and unconfirmed attempt distinguished; unknown blocks replay after a second Host restart');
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
    assert.ok(events.slice(original.length).every(e =>
      ['session/end-seed', 'permission/preset', 'sandbox/mode', 'approval/policy'].includes(e.type)));
  }
  await context.fiber.dispose();
  console.log('PASS durable history preserved; no additional turn, assistant message or tool');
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
