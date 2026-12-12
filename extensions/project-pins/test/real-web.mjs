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

if (process.argv.length !== 4) throw Error('Pass the prepared DSH node_modules and Chromium paths');
const modules = resolve(process.argv[2]);
const cli = join(modules, '@deepseek-ai/dsh/lib/bin.js');
const { chromium } = createRequire(import.meta.url)('playwright');
const home = mkdtempSync(join(tmpdir(), 'project-pin-web-'));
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

async function seed() {
  // Use the official JSONL writer. Matching 0.3.0-rc.1 projection checkpoints
  // supply the five synthetic titles and nonempty flags on a cold boot.
  const from = createRequire(join(modules, '../package.json'));
  const load = name => import(pathToFileURL(from.resolve('@deepseek-ai/' + name)));
  const { Context } = await load('cordis');
  const { JsonlSessionPersistence } = await load('dsh-session-persistence-jsonl');
  const context = new Context();
  const writer = new JsonlSessionPersistence(context, { root: join(state, 'sessions') });
  const cache = join(state, 'storages', 'session_projcache', 'sessions');
  mkdirSync(cache, { recursive: true });
  let time = Date.now() - 30000;
  for (const [key, title] of [['b1', 'B-only'], ['b2', 'Shared'], ['a1', 'Alpha'], ['a2', 'Shared'], ['a3', 'Shared']]) {
    const cwd = join(work, key[0], 'Project');
    mkdirSync(cwd, { recursive: true });
    // Deliberately collide both the title and the last eight id characters.
    const suffix = title === 'Shared' ? '-suffix00' : '';
    const header = { version: 4, id: 'synthetic-' + key + suffix, createdAt: ++time, cwd, isSeeded: false };
    const session = await writer.create(header);
    await session.append([
      { type: 'turn/start', seq: 0, time, data: { turn: 1 } },
      { type: 'turn/end', seq: 1, time: time + 2, data: { turn: 1, reason: { kind: 'completed' } } },
      { type: 'session/title', seq: 2, time: time + 5, data: { title, messageSeqs: [], source: { kind: 'user' } } },
    ]);
    await session.flush();
    const identity = { formatVersion: 4, createdAt: time, cwd, isSeeded: false, inheritedEventCount: 0 };
    const rows = {
      sessionListMetadata: { seq: 2, ver: 1, val: { blank: false, lastPromptAt: null } },
      title: { seq: 2, ver: 1, val: title },
    };
    writeFileSync(join(cache, session.id + '.json'), JSON.stringify({ version: 7, record: { identity, rows } }));
    await session.close();
  }
  await context.fiber.dispose();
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
    page.on('pageerror', e => errors.push(e.name));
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
    await page.goto(url, { waitUntil: 'domcontentloaded' });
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
  let page = await start();
  const dialog = () => page.getByRole('dialog', { name: 'プロジェクト内のピン' });
  const chooser = () => dialog().getByRole('combobox');
  const menu = () => page.getByText('プロジェクト内のピン…', { exact: true }).click();
  const native = () => page.locator('[data-row-key="session:synthetic-a1"]');
  const group = () => dialog().getByRole('region', { name: 'ここに固定した会話' });
  const row = name => dialog().getByRole('article', { name, exact: true });
  const alpha = () => row('Alpha');
  const launch = () => page.getByRole('button', { name: 'プロジェクト内のピン', exact: true }).click();
  const close = () => dialog().getByText('閉じる', { exact: true }).click();
  const local = async (pinned, global) => {
    await alpha().getByText(global ? /全体にピン済み/ : /全体未固定/).waitFor();
    await alpha().getByText(pinned ? 'ここから外す' : 'ここに固定').waitFor();
    assert.equal(await group().getByText('Alpha', { exact: true }).count(), Number(pinned));
  };
  const setGlobal = async pinned => {
    await native().click({ button: 'right' });
    const labels = ['セッションをピン留め', 'セッションのピン留めを解除'];
    await page.getByText(labels[Number(!pinned)], { exact: true }).click();
    await native().locator('button[aria-label="' + labels[Number(pinned)] + '"]').waitFor({ state: 'attached' });
  };

  await native().click({ button: 'right' });
  await menu();
  await local(false, false);
  const A = await chooser().inputValue();
  const options = chooser().getByRole('option');
  assert.equal(await options.count(), 2);
  assert.equal(new Set(await options.allTextContents()).size, 2);
  const B = (await options.evaluateAll(list => list.map(i => i.value))).find(id => id !== A);
  await alpha().getByText('ここに固定').click();
  await local(true, false);
  await close();
  await setGlobal(true);
  await page.getByText('Project', { exact: true }).first().click({ button: 'right' });
  await menu();
  await local(true, true);
  console.log('PASS session and workspace entries; global and local coexist');

  const shared = key => row('Shared').filter({ hasText: key });
  const change = '**/api/tobkiriProjectPins/change';
  // A successful request reaches the same Host again at the old revision.
  await page.route(change, async route => {
    const first = await route.fetch({ maxRedirects: 0 });
    assert.equal(first.ok(), true);
    await route.continue();
  }, { times: 1 });
  await shared('a2').getByText('ここに固定').click();
  await dialog().getByText(/別の更新/).waitFor();
  await shared('a2').getByText('ここから外す').waitFor();
  await shared('a3').getByText('ここに固定').waitFor();
  const search = dialog().getByRole('searchbox');
  await search.fill('Shared');
  assert.equal(await alpha().count(), 0);
  assert.equal(await group().getByText('Shared', { exact: true }).count(), 1);
  await search.clear();
  await chooser().selectOption(B);
  await row('B-only').waitFor();
  assert.equal(await alpha().count(), 0);
  assert.equal(await group().getByRole('article').count(), 0);
  await row('B-only').getByText('ここに固定').click();
  await row('B-only').getByText('ここから外す').waitFor();
  await chooser().selectOption(A);
  await local(true, true);
  console.log('PASS duplicate project and session titles, independent lists and search');

  await page.route(change, route => route.abort());
  await alpha().getByText('ここから外す').click();
  await dialog().getByText(/保存を確認できません/).waitFor();
  assert.equal(await dialog().getByRole('article').count(), 0);
  await page.unroute(change);
  await dialog().getByText('再読込', { exact: true }).click();
  await local(true, true);
  console.log('PASS blocked change shows unconfirmed state and recovers without guessing');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await native().waitFor();
  await launch();
  await chooser().selectOption(A);
  await local(true, true);
  await page.close();
  await stop();
  page = await start();
  await native().waitFor();
  await launch();
  await chooser().selectOption(A);
  await local(true, true);
  await shared('a2').getByText('ここから外す').waitFor();
  await chooser().selectOption(B);
  await row('B-only').getByText('ここから外す').waitFor();
  await chooser().selectOption(A);
  await local(true, true);
  console.log('PASS browser reload, new Host process and browser context, both projects');

  await alpha().getByText('ここから外す').click();
  await local(false, true);
  await alpha().getByText('ここに固定').click();
  await local(true, true);
  await close();
  await setGlobal(false);
  await launch();
  await chooser().selectOption(A);
  await local(true, false);
  await page.keyboard.press('Escape');
  await dialog().waitFor({ state: 'hidden' });
  console.log('PASS both directions of unpin');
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
  await seed();
  browser = await chromium.launch({ executablePath: resolve(process.argv[3]),
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  await check();
  assert.deepEqual(errors, []);
  assert.equal(external, 0);
  assert.equal(existsSync(env.BLOCKED_LOG), false);
  console.log('PASS no browser exceptions or non-loopback app requests');
} catch (error) {
  console.error(String(error.message).replace(/https?:\/\/\S+/g, '<url>').slice(0, 700));
  process.exitCode = 1;
} finally {
  await browser?.close();
  await stop();
  rmSync(home, { recursive: true, force: true });
}
