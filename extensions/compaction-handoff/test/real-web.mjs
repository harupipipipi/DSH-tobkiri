// Opt-in integration test. No existing profile, account or conversation is used.
import { compactFixture } from './fixture.mjs';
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
const home = mkdtempSync(join(tmpdir(), 'compaction-handoff-web-'));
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
const refs = {};
const packets = [];
const roots = ['synthetic-a', 'synthetic-b', 'synthetic-control'];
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
  const generated = id === roots[2] ? { events: fixture(id, createdAt) } : await compactFixture(load, header, id === roots[0]);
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
      if (path.startsWith('/api/tobkiriCompactionHandoff/')) calls.push(path.split('/').at(-1));
      if (path === '/api/session/prompt') errors.push('Unexpected prompt');
    });
    page.on('console', message => {
      if (/slot entry crashed/.test(message.text())) errors.push('Slot crashed');
    });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        if (url.pathname === '/api/tobkiriCompactionHandoff/read') {
          const response = await route.fetch({ maxRedirects: 0 });
          const body = await response.text();
          if (!response.ok()) errors.push('Host read failed');
          if (body.includes('SYNTHETIC_') || /SYNTHETIC_|compactionId|spillPath|arguments/.test(route.request().postData() ?? '')) {
            errors.push('Unexpected content in extension traffic');
          }
          packets.push(body);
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

const title = '圧縮前後の引継ぎ';
async function check(source) {
  let page;
  const pane = () => page.getByRole('region', { name: title });
  const button = () => pane().getByRole('button', { name: '圧縮記録を照合' });
  async function open(id) {
    const row = page.locator('[data-row-key="session:' + id + '"]');
    await row.waitFor();
    if (await row.getAttribute('aria-selected') !== 'true') await row.click();
    await page.locator('[data-row-key="session:' + id + '"][aria-selected="true"]').waitFor();
    await page.locator('[data-sidebar-right-expand]').click();
    await page.locator('[data-sidebar-right-guide-entry="tobkiri-compaction-handoff"]').click();
    await button().waitFor();
    assert.equal(await pane().locator('article').count(), 0);
  }
  async function run(id, expire) {
    const before = calls.length;
    await open(id);
    assert.equal(calls.length, before, 'no automatic requests on startup or tab open');
    if (expire) await page.clock.install();
    await button().click();
    await pane().locator('article,[role=status]').first().waitFor();
    const text = await pane().innerText();
    assert(!text.includes('SYNTHETIC_'));
    assert.deepEqual(calls.slice(before), ['read']);
    if (id === roots[2]) {
      assert(text.includes('圧縮の記録はありません。'));
      assert(!text.includes('ツール #'));
      return;
    }
    const r = refs[id];
    assert(text.includes('圧縮 #' + r.start + ' → 要約 #' + r.summary + ' → 終了 #' + r.end), text);
    assert(text.includes('ツール #' + r.tool));
    assert(text.includes('承認要求 #' + r.ask));
    assert(text.includes('元の結果 #' + r.original + ' → 省略 #' + (r.replacement - 1) + ' → 置換 #' + r.replacement));
    assert(text.includes('転送済み承認待ち：0 件'));
    assert(!text.includes('承認要求 #6'));
    if (id === roots[0]) {
      assert(text.includes('圧縮後に結果記録 #' + r.result));
      assert(text.includes('圧縮後に決定記録 #' + r.decision));
      if (expire) {
        await page.clock.fastForward(61000);
        await pane().getByRole('status').waitFor();
        assert(!(await pane().innerText()).includes('要約 #'));
        assert.deepEqual(calls.slice(before), ['read']);
        console.log('PASS displayed references expire after 60 seconds without automatic refresh');
      }
    } else {
      assert(text.includes('中断時の補完記録 #' + source[id].length + '。実行結果は不明です。'), text);
      assert(!text.includes('圧縮後に結果記録'));
      assert(text.includes('決定記録は未確認。現在の個別状態は不明です。'));
    }
  }
  for (let i = 1; i <= 2; i++) {
    page = await start();
    for (const id of roots) await run(id, i === 2 && id === roots[0]);
    assert.equal(calls.length, i * roots.length);
    assert.equal(packets.length, i * roots.length);
    console.log('PASS Host boot ' + i + ': official compact and prune with synthetic summary, post-cut receipts vs interrupted pending, separate no-compaction Session');
    await page.close();
    await stop();
  }
  console.log('PASS read only on demand, same scoped references after restart, no fixture data in extension traffic or pane');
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
  await check(source);
  const { context, store } = await persistence();
  for (const id of roots) {
    const original = source[id];
    const reader = await store.open(id, 'read');
    const { events } = await reader.read();
    await reader.close();
    assert.deepEqual(events.slice(0, original.length), original);
    const added = events.slice(original.length);
    if (id === roots[1]) {
      const repair = added.splice(0, 3);
      assert.deepEqual(repair.map(e => e.type), ['tool/result', 'step/end', 'turn/end']);
      assert.equal(repair[0].data.error.code, 'TOOL_OUTCOME_UNKNOWN');
      assert.deepEqual(repair[0].sourceEventSeqs, [refs[id].tool]);
      assert.equal(repair[2].data.reason.kind, 'interrupted');
    }
    assert.ok(added.every(e =>
      ['session/end-seed', 'permission/preset', 'sandbox/mode', 'approval/policy'].includes(e.type)));
  }
  await context.fiber.dispose();
  console.log('PASS history preserved; exactly one native TOOL_OUTCOME_UNKNOWN recovery, no new turn, assistant message, approval or tool call');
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
