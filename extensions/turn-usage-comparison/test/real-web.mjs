// Opt-in integration test. No existing profile, account or conversation is used.
import { fixture } from './fixture.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
const home = mkdtempSync(join(tmpdir(), 'turn-usage-comparison-web-'));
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
let browser, child, external = 0, pauseReady;
const sockets = [];
const errors = [];

const calls = [];
const refs = {};
const packets = [];
const roots = ['synthetic-history', 'synthetic-interrupted', 'synthetic-empty'];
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
  const createdAt = Date.now() - 60000;
  const header = { version: 4, id, createdAt, cwd: work, isSeeded: false };
  const generated = await fixture(load, id, createdAt);
  const { events } = generated;
  refs[id] = generated.refs;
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
  sockets.length = 0;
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
      if (path.startsWith('/api/tobkiriTurnUsageComparison/')) calls.push(path.split('/').at(-1));
      if (path === '/api/session/prompt') errors.push('Unexpected prompt');
    });
    page.on('console', message => {
      if (/slot entry crashed/.test(message.text())) errors.push('Slot crashed');
    });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        if (url.pathname === '/api/tobkiriTurnUsageComparison/read') {
          const response = await route.fetch({ maxRedirects: 0 });
          const body = await response.text();
          if (!response.ok()) errors.push('Host read failed');
          if (body.includes('SYNTHETIC_') || /SYNTHETIC_|message|stream|arguments/.test(route.request().postData() ?? '')) {
            errors.push('Unexpected content in extension traffic');
          }
          const packet = JSON.parse(body).result;
          if (packet.ok !== true) errors.push('Host read was rejected');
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
      if (target.protocol !== 'ws:' || target.host !== host) { external++; socket.close(); return; }
      sockets.push(socket);
      const server = socket.connectToServer();
      let pending;
      server.onMessage(data => {
        if (pending) { pending.push(data); return; }
        if (pauseReady) {
          let frame;
          try { frame = JSON.parse(data); } catch {}
          const ready = [frame, frame?.item, frame?.value, frame?.data, frame?.payload, frame?.value?.data]
            .some(item => item?.type === 'ready' && typeof item.clientId === 'string');
          if (ready) {
            const gate = pauseReady;
            pending = [data];
            gate.arrived.resolve();
            void gate.release.promise.then(() => {
              for (const message of pending) socket.send(message);
              pending = undefined;
            });
            return;
          }
        }
        socket.send(data);
      });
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

const title = '実行記録の比較';
async function check() {
  let page;
  const pane = () => page.getByRole('region', { name: title });
  const button = () => pane().getByRole('button', { name: '表示中の履歴から選ぶ' });
  const compare = () => pane().getByRole('button', { name: '選択した範囲を比較' });
  async function open(id) {
    const before = calls.length;
    const row = page.locator('[data-row-key="session:' + id + '"]');
    await row.waitFor();
    if (await row.getAttribute('aria-selected') !== 'true') await row.click();
    await page.locator('[data-row-key="session:' + id + '"][aria-selected="true"]').waitFor();
    await page.locator('[data-sidebar-right-expand]').click();
    await page.locator('[data-sidebar-right-guide-entry="tobkiri-turn-usage-comparison"]').click();
    await button().waitFor();
    assert.equal(await pane().locator('article').count(), 0);
    await button().click();
    await compare().waitFor();
    assert(await compare().isDisabled());
    assert.equal(calls.length, before);
  }
  async function run(from, to) {
    const before = calls.length;
    await pane().getByLabel('開始ターン', { exact: true }).selectOption(String(from));
    await pane().getByLabel('終了ターン', { exact: true }).selectOption(String(to));
    await pane().getByLabel('経過の合計（秒）').fill('4');
    await pane().getByLabel('モデルの確定記録').fill('2');
    await pane().getByLabel('ツールの要求記録').fill('3');
    assert.equal(calls.length, before);
    await compare().click();
    await pane().locator('article,[role=status]').first().waitFor();
    const text = await pane().innerText();
    assert(!text.includes('SYNTHETIC_'));
    assert.deepEqual(calls.slice(before), ['read']);
    const report = packets.at(-1);
    assert.equal(report.kind, 'ready', text);
    return { text, report };
  }

  const expected = [];
  for (let i = 1; i <= 2; i++) {
    page = await start();
    await open(roots[0]);
    const first = await run(0, 1);
    const { text, report } = first, ref = refs[roots[0]];
    assert.equal(report.rows.length, 2);
    assert.deepEqual(report.marks, { seconds: ref.secondEnd, models: ref.model, tools: ref.call });
    assert.deepEqual(report.rows.map(r => r.elapsed), [2000, 3500]);
    assert.equal(report.rows[0].retryWait, 1);
    assert.equal(report.rows[0].retryEdge, 1);
    assert.equal(report.rows[0].peak, 2);
    assert.equal(report.rows[1].skipped, 1);
    assert(text.includes('経過：5.5 秒') && text.includes('モデル確定記録 3 件 · ツール要求記録 3 件'), text);
    assert(text.includes('確認できたトークン：42（総量の記録 1/3）'));
    assert(text.includes('目安への初回到達記録') && text.includes('公式の終了記録と内訳'));
    assert(text.includes('ターン 2：取消（ユーザー）') && !text.includes('ターン 3：') && !text.includes('899'));
    await pane().getByLabel('モデルの確定記録').fill('0');
    assert.equal(await pane().locator('article').count(), 0);
    assert(await compare().isDisabled());
    const other = await run(2, 2);
    assert(other.text.includes('ターン 3：出力トークン上限の記録') && !other.text.includes('取消（ユーザー）'));
    assert.equal(other.report.marks.tools, null);
    assert.equal(other.report.rows[0].tokens, 899);

    // Delay only the authentic new ready event; keep the same tab and Host.
    if (i === 1) {
      const before = calls.length, origin = await page.evaluate(() => performance.timeOrigin);
      const gate = pauseReady = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
      try {
        assert(sockets.length);
        for (const socket of sockets.splice(0)) await socket.close({ code: 1012, reason: 'fixture reconnect' }).catch(() => {});
        await Promise.race([gate.arrived.promise, wait(12000, undefined, { ref: false }).then(() => { throw Error('No replacement ready'); })]);
        await pane().getByText('接続を確認できません。復旧後に履歴を選び直してください。', { exact: true }).waitFor();
        assert.equal(await pane().locator('article,fieldset').count(), 0);
        assert(await button().isDisabled());
        assert.equal(calls.length, before);
      } finally {
        pauseReady = undefined;
        gate.release.resolve();
      }
      await pane().getByText('履歴か接続が変わりました。選び直してください。', { exact: true }).waitFor();
      assert.equal(await pane().locator('article,fieldset').count(), 0);
      assert.equal(await page.evaluate(() => performance.timeOrigin), origin);
      assert.equal(calls.length, before);
    }
    console.log('PASS boot ' + i + ': current selected scope only, multi-turn first crossings vs native cancellation, retry and overlapping requests');
    await open(roots[1]);
    const interrupted = await run(0, 0);
    const recovery = interrupted.report.rows[0];
    assert.equal(recovery.uncertain, 1);
    assert.equal(recovery.noStart, 1);
    assert.equal(recovery.tools, 1);
    assert.equal(recovery.elapsed, null);
    assert.equal(recovery.samples, 0);
    assert(interrupted.text.includes('中断後に復元') && interrupted.text.includes('経過：不明'));
    assert(!interrupted.text.includes('SYNTHETIC_') && !interrupted.text.includes('ターン 1：通常終了'));
    await open(roots[2]);
    const blocked = await run(0, 0);
    assert(blocked.text.includes('ターン 1：ブロック'));
    assert.equal(blocked.report.rows[0].steps, 0);
    assert.equal(blocked.report.rows[0].tools, 0);
    assert.equal(blocked.report.rows[0].messages, 0);
    const all = [report, other.report, interrupted.report, blocked.report];
    if (i === 1) expected.push(...all);
    else assert.deepEqual(all, expected);
    console.log('PASS boot ' + i + ': restore distinguishes unknown outcome, never started, unmeasured duration and empty blocked turn');
    await page.close();
    await stop();
  }
  assert.equal(calls.length, 8);
  console.log('PASS identical comparisons after restart; no automatic requests, leaked fixture data or cross-Session totals');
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
    const added = events.slice(original.length);
    if (id === roots[1]) {
      const repair = added.splice(0, 4);
      assert.deepEqual(repair.map(e => e.type), ['tool/result', 'tool/result', 'step/end', 'turn/end']);
      assert.equal(repair[0].data.error.code, 'TOOL_OUTCOME_UNKNOWN');
      assert.deepEqual(repair[0].sourceEventSeqs, [refs[id].call]);
      assert.equal(repair[1].data.error.code, 'TOOL_NOT_STARTED');
      assert.equal(repair[3].data.reason.kind, 'interrupted');
    }
    assert.ok(added.every(e =>
      ['session/end-seed', 'permission/preset', 'sandbox/mode', 'approval/policy'].includes(e.type)));
  }
  await context.fiber.dispose();
  console.log('PASS history preserved; native TOOL_OUTCOME_UNKNOWN and TOOL_NOT_STARTED recovery only, no new turn, assistant message, approval or tool call');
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
