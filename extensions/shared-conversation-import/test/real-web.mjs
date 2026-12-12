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
import { reply } from './fixture.mjs';

if (![4, 5].includes(process.argv.length)) throw Error('Pass the prepared DSH node_modules and Chromium paths');
const scenario = process.argv[4] ?? 'normal';
assert.ok(['normal', 'read-only', 'mismatch'].includes(scenario));
const mode = scenario === 'read-only' ? 'read-only' : 'workspace-write';
const modules = resolve(process.argv[2]);
const cli = join(modules, '@deepseek-ai/dsh/lib/bin.js');
const { chromium } = createRequire(import.meta.url)('playwright');
const home = mkdtempSync(join(tmpdir(), 'shared-copy-web-'));
const work = join(home, 'work');
const state = join(home, '.dsh');
const plugin = join(home, 'plugin');
const env = {
  DSH_PERMISSION_MODE: mode, PATH: process.env.PATH, HOME: home, DSH_HOME: state, LANG: 'ja_JP.UTF-8', NO_COLOR: '1',
  DSH_TELEMETRY_DISABLED: '1', BLOCKED_LOG: join(home, 'blocked'),
  NODE_OPTIONS: '--import=' + new URL('./loopback.mjs', import.meta.url).href,
  npm_config_registry: 'http://127.0.0.1:1', npm_config_offline: 'true',
  npm_config_ignore_scripts: 'true', PNPM_DISABLE_SELF_UPDATE_CHECK: 'true', CI: '1',
};
let browser, child, external = 0;
const errors = [];

async function seed() {
  // Use the official JSONL writer. Matching 0.3.0-rc.1 projection checkpoints
  // supply the two synthetic titles and nonempty flags on a cold boot.
  const from = createRequire(join(modules, '../package.json'));
  const load = name => import(pathToFileURL(from.resolve('@deepseek-ai/' + name)));
  const { Context } = await load('cordis');
  const { JsonlSessionPersistence } = await load('dsh-session-persistence-jsonl');
  const context = new Context();
  const writer = new JsonlSessionPersistence(context, { root: join(state, 'sessions') });
  const cache = join(state, 'storages', 'session_projcache', 'sessions');
  mkdirSync(cache, { recursive: true });
  let time = Date.now() - 30000;
  for (const [key, title] of [['b1', 'B-only'], ['a1', 'Alpha']]) {
    const cwd = join(work, key[0], 'Project-' + key[0]);
    mkdirSync(cwd, { recursive: true });
    const header = { version: 4, id: 'synthetic-' + key, createdAt: ++time, cwd, isSeeded: false };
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

async function readSynthetic(id) {
  const from = createRequire(join(modules, '../package.json'));
  const load = name => import(pathToFileURL(from.resolve('@deepseek-ai/' + name)));
  const { Context } = await load('cordis');
  const { JsonlSessionPersistence } = await load('dsh-session-persistence-jsonl');
  const context = new Context();
  const reader = new JsonlSessionPersistence(context, { root: join(state, 'sessions') });
  const handle = await reader.open(id, 'read');
  const { header } = handle;
  const { events } = await handle.read();
  await handle.close();
  await context.fiber.dispose();
  return { header, events };
}

async function check() {
  const original = await readSynthetic('synthetic-a1');
  let page = await start();
  const originalRow = page.locator('[data-row-key^="session:"][aria-selected="true"]').first();
  const blankId = (await originalRow.getAttribute('data-row-key')).slice('session:'.length);
  const permissions = events => events.filter(e =>
    ['approval/policy', 'permission/preset', 'sandbox/mode'].includes(e.type)).map(e => [e.type, e.data]);
  const title = '共有記録: Synthetic review';
  const waitForReply = async () => {
    await page.waitForFunction(() => document.body.innerText.includes('Final answer'), undefined, { timeout: 12000 }).catch(async error => {
      console.log('Open failed', errors, 'Catalog miss:', await page.getByText(/一覧への反映/).count());
      throw error;
    });
  };
  await page.locator('[data-composer-input="true"]:visible').first().waitFor();
  const dialog = () => page.getByRole('dialog', { name: '共有会話のコピーを取り込む' });
  const launch = async () => {
    await page.getByText('Project-b', { exact: true }).first().click({ button: 'right' });
    await page.getByText('共有会話のコピーを取り込む…', { exact: true }).click();
    await dialog().waitFor();
    await dialog().locator('input[type=file], [role=alert]').first().waitFor({ state: 'attached' });
  };
  const file = value => dialog().locator('input[type=file]').setInputFiles({
    name: 'local.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)),
  });
  const button = () => dialog().getByText('新しい会話として取り込む', { exact: true });
  const calls = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/tobkiriSharedImport/copy') calls.push(request.postData());
  });
  await launch();
  if (scenario === 'mismatch') {
    await dialog().getByText(/安全な権限を確認できない/).waitFor();
    assert.equal(await dialog().locator('input[type=file]').count(), 0);
    assert.equal(await button().isDisabled(), true);
    assert.equal(calls.length, 0);
    await page.close();
    await stop();
    const blank = await readSynthetic(blankId);
    assert.ok(blank.events.some(e => e.type === 'sandbox/mode' && e.data.mode === 'read-only'));
    assert.deepEqual(await readSynthetic('synthetic-a1'), original);
    console.log('PASS read-only user default vs broader seed default: rejected before file or copy');
    return;
  }
  await dialog().getByText(mode === 'read-only' ? /通常設定: 読み取り専用/ : /通常設定: ワークスペース内の書き込み/).waitFor();
  await file(reply());
  await dialog().getByText(/含まれる添付/).waitFor();
  const preview = await dialog().innerText();
  assert.ok(preview.includes('Project-b') && preview.includes(title));
  assert.match(preview, /出典（未認証）: Tobkiri defaultspack v2/);
  assert.match(preview, /6 件 → 記録として 4 件/);
  assert.match(preview, /添付 0 件。欠損・省略 1 件: notes.txt/);
  await dialog().getByText('取り込む発言をすべて確認').click();
  assert.doesNotMatch(await dialog().innerText(), /IGNORED-/);
  assert.equal(await button().isDisabled(), true);
  await dialog().getByRole('checkbox').check();
  await dialog().getByText('キャンセル').click();
  assert.equal(calls.length, 0);
  console.log('PASS preview, target, warning, missing attachment, cancel without RPC');

  await launch();
  await file(reply());
  await dialog().getByRole('checkbox').check();
  await file({ ...reply(), schema_version: 3 });
  await dialog().getByRole('alert').filter({ hasText: /v2/ }).waitFor();
  assert.equal(await button().isDisabled(), true);
  const broken = reply();
  broken.assets.omitted[0].message_index = 66;
  await file(broken);
  await dialog().getByRole('alert').filter({ hasText: /欠損情報/ }).waitFor();
  assert.equal(await button().isDisabled(), true);
  await file(reply());
  await dialog().getByRole('checkbox').waitFor();
  assert.equal(await dialog().getByRole('checkbox').isChecked(), false);
  assert.equal(calls.length, 0);
  console.log('PASS replacing the file invalidates confirmation; broken and unknown versions do not submit');

  await dialog().getByRole('checkbox').check();
  await button().click();
  await dialog().getByText(/新しい会話に保存しました/).waitFor();
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0], /IGNORED-|synthetic-a1|old-1/);
  const id = (await dialog().innerText()).match(/ID: ([a-f0-9-]+)/)?.[1];
  assert.ok(id);
  await dialog().getByText('コピーを開く').click();
  await waitForReply();
  assert.match(await page.locator('body').innerText(), /取り込み元の記録.*未信頼/);
  await page.close();
  await stop();
  const copy = await readSynthetic(id);
  assert.equal(copy.header.cwd, join(work, 'b', 'Project-b'));
  assert.notEqual(id, original.header.id);
  assert.deepEqual(await readSynthetic('synthetic-a1'), original);
  assert.doesNotMatch(JSON.stringify(copy), /IGNORED-|synthetic-a1|old-\d/);
  const events = copy.events;
  const blank = await readSynthetic(blankId);
  assert.deepEqual(permissions(events), permissions(blank.events));
  assert.deepEqual(events.slice(0, 14).map(e => e.type), [
    'turn/start', 'step/start', 'system/message', 'user/message', 'assistant/message', 'step/end', 'turn/end', 'session/title',
    'turn/start', 'step/start', 'user/message', 'assistant/message', 'step/end', 'turn/end',
  ]);
  assert.deepEqual(events[2].data.message.content, []);
  const records = [events[3].data, events[4].data.message, events[10].data, events[11].data.message];
  assert.equal(new Set(records.map(m => m.id)).size, 4);
  assert.ok(records.every(m => m.content[0].text.includes('取り込み元の記録')));
  assert.ok(events.slice(14).every(e => ['session/end-seed', 'permission/preset', 'sandbox/mode', 'approval/policy'].includes(e.type)));
  // DSH itself appends the recipient profile's defaults after the seed.
  assert.deepEqual(events.filter(e => e.type === 'approval/policy').map(e => e.data.policy), ['ask']);
  assert.deepEqual(events.filter(e => e.type === 'permission/preset').map(e => e.data.preset), [mode]);
  assert.deepEqual(events.filter(e => e.type === 'sandbox/mode').map(e => e.data.mode), [mode]);
  console.log('PASS durable fresh IDs, empty system head, native defaults only, no source authorities');

  page = await start();
  const project = page.locator('[data-row-key^="workspace:"]').filter({ hasText: 'Project-b' });
  await project.waitFor();
  const item = page.locator('[data-row-key="session:' + id + '"]');
  // Cold startup can expand the most recent Workspace after painting its title.
  // Wait for the composer before inspecting the group's own disclosure state.
  await page.locator('[data-composer-input="true"]:visible').first().waitFor();
  if (await project.getAttribute('aria-expanded') === 'false') await project.click();
  await item.click();
  await waitForReply();
  const editor = page.locator('[data-composer-input="true"]:visible').first();
  // Stay clear of the standard welcome hint at the center of the composer.
  await editor.click({ position: { x: 16, y: 6 } });
  await page.keyboard.insertText('Local recipient draft');
  assert.ok((await editor.innerText()).includes('Local recipient draft'));
  await page.close();
  await stop();
  assert.deepEqual(await readSynthetic(id), copy);
  console.log('PASS offline restart, explicit open, recipient draft, no new turn or tool action');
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
    ...(scenario === 'mismatch' ? [{ id: 'permission', config: {
      defaultPreset: 'read-only', presets: {
        'read-only': { sandbox: 'read-only', approval: 'ask' },
        'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
      },
    } }] : []),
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
  console.error(String(error.message).replace(/https?:\/\/\S+/g, '<url>').slice(0, 1650));
  process.exitCode = 1;
} finally {
  await browser?.close();
  await stop();
  rmSync(home, { recursive: true, force: true });
}
