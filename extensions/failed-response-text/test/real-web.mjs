// Opt-in integration test. No existing profile, account or conversation is used.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { fixture, visible } from './fixture.mjs';

if (process.argv.length !== 4) throw Error('Pass the prepared DSH node_modules and Chromium paths');
const modules = resolve(process.argv[2]);
const cli = join(modules, '@deepseek-ai/dsh/lib/bin.js');
const { chromium } = createRequire(import.meta.url)('playwright');
const home = mkdtempSync(join(tmpdir(), 'attempt-web-'));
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

const id = 'synthetic-attempt';
const from = createRequire(join(modules, '../package.json'));
const load = name => import(pathToFileURL(from.resolve('@deepseek-ai/' + name)));
async function persistence() {
  const { Context } = await load('cordis');
  const { JsonlSessionPersistence } = await load('dsh-session-persistence-jsonl');
  const context = new Context();
  const store = new JsonlSessionPersistence(context, { root: join(state, 'sessions') });
  return { context, store };
}
async function seed() {
  const { context, store } = await persistence();
  const { validateSessionLog } = await load('dsh-session-store');
  const { deriveEventMessage } = await load('dsh-session');
  const { assistantStreamHasVisibleText, joinAssistantStreamText } = await load('dsh-llm');
  const createdAt = Date.now() - 30000;
  const header = { version: 4, id, createdAt, cwd: work, isSeeded: false };
  const events = fixture(createdAt);
  validateSessionLog(header, events);
  const { stream } = events.findLast(e => e.type === 'assistant/attempt' && e.data.turn === 1).data;
  assert.equal(assistantStreamHasVisibleText(stream), true);
  assert.equal(joinAssistantStreamText(stream), visible);
  assert.equal(assistantStreamHasVisibleText(stream.filter(e =>
    e.type === 'reasoning-chunks' || e.type === 'tool-call-chunks')), false);
  for (const event of events.filter(e => e.type === 'assistant/attempt')) {
    assert.equal(deriveEventMessage(event), null);
  }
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
    title: { seq, ver: 1, val: 'Attempt fixture' },
  };
  writeFileSync(join(dir, id + '.json'), JSON.stringify({ version: 7, record: { identity, rows } }));
  return events;
}

async function start() {
  child = spawn(process.execPath, [cli, '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'],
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
      if (new URL(request.url()).pathname === '/api/session/prompt') errors.push('Unexpected prompt');
    });
    page.on('console', message => {
      if (/slot entry crashed/.test(message.text())) errors.push('Slot crashed');
    });
    await page.route('**/*', route => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      external++;
      return route.abort();
    });
    await page.routeWebSocket('**/*', socket => {
      const target = new URL(socket.url());
      if (target.protocol === 'ws:' && target.host === host) socket.connectToServer();
      else { external++; socket.close(); }
    });
    // Never touch the operating system clipboard.
    await page.addInitScript(() => {
      window.copies = [];
      Object.defineProperty(navigator, 'clipboard', { value: { async writeText(text) {
        if (window.denyCopy) throw Error('Denied');
        window.copies.push(text);
      } } });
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

async function check() {
  async function open(page) {
    const item = page.locator('[data-row-key="session:' + id + '"]');
    const card = page.getByRole('region', { name: '途中で失敗した応答' });
    await item.waitFor();
    if (await item.getAttribute('aria-selected') !== 'true') await item.click();
    await page.getByText('Final success', { exact: true }).first().waitFor();
    await card.waitFor();
    assert.equal(await card.count(), 1);
    assert.match(await card.innerText(), /途中で失敗 · 未完了/);
    assert.doesNotMatch(await page.locator('body').innerText(), /PRIVATE-|DO-NOT-JOIN/);
    assert.equal(await page.locator('[data-turn-tail="1"]').getByRole('region', { name: '途中で失敗した応答' }).count(), 1);
    assert.equal(await card.locator('pre').textContent(), visible);
    assert.equal(await card.locator('em, a, img, iframe').count(), 0);
    assert.doesNotMatch(await card.innerText(), /PRIVATE-|DO-NOT-JOIN|Final success/);
    assert.equal(await card.getByRole('button').count(), 1);
    assert.deepEqual(await page.evaluate(() => window.copies), []);
    return card;
  }
  const page = await start();
  const card = await open(page);
  await card.getByRole('button', { name: '途中の本文をコピー' }).click();
  await card.getByText('コピーしました', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.copies), [visible]);
  await page.evaluate(() => { window.denyCopy = true; });
  await card.getByRole('button').click();
  await card.getByText(/コピーできません/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.copies), [visible]);
  console.log('PASS one failure card, visible text only, explicit copy and refusal');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('[data-row-key^="session:"][aria-selected="true"]').first().waitFor();
  await open(page);
  await page.close();
  await stop();
  const restarted = await start();
  await open(restarted);
  await restarted.close();
  await stop();
  console.log('PASS same isolated card on reload and Host restart, no auto copy or prompt');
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
  const original = await seed();
  browser = await chromium.launch({ executablePath: resolve(process.argv[3]),
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  await check();
  const { context, store } = await persistence();
  const reader = await store.open(id, 'read');
  const { events } = await reader.read();
  await reader.close();
  await context.fiber.dispose();
  assert.deepEqual(events.slice(0, original.length), original);
  assert.ok(events.slice(original.length).every(e =>
    ['session/end-seed', 'permission/preset', 'sandbox/mode', 'approval/policy'].includes(e.type)));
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
