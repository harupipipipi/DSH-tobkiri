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
const home = mkdtempSync(join(tmpdir(), 'candidate-gates-web-'));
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
      if (path.startsWith('/api/tobkiriCandidateGates/')) calls.push(path.split('/').at(-1));
      if (path === '/api/session/prompt') errors.push('Unexpected prompt');
    });
    page.on('console', message => {
      if (/slot entry crashed/.test(message.text())) errors.push('Slot crashed');
    });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        if (loseNext && url.pathname === '/api/tobkiriCandidateGates/record') {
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

const title = '候補の版別判定';
const target = '合成メニュー';
const gates = ['表記', '読みやすさ'];
async function check() {
  let page;
  const pane = () => page.getByRole('region', { name: title });
  const byRole = (role, name) => pane().getByRole(role, { name, exact: true });
  const button = name => byRole('button', name);
  const click = name => button(name).click();
  const field = name => byRole('textbox', name);
  const select = (name, choice) => byRole('combobox', name).selectOption(choice);
  const text = async value => {
    await page.waitForFunction(s => document.querySelector('.tk-cg')?.innerText.includes(s), value);
  };
  async function open(id) {
    const row = page.locator('[data-row-key="session:' + id + '"]');
    await row.waitFor();
    if (await row.getAttribute('aria-selected') !== 'true') await row.click();
    await page.locator('[data-row-key="session:' + id + '"][aria-selected="true"]').waitFor();
    await page.locator('[data-sidebar-right-expand]').click();
    await page.locator('[data-sidebar-right-guide-entry="tobkiri-candidate-gates"]').click();
    await button('新しい候補').waitFor();
    assert(!(await pane().innerText()).includes(target));
  }
  async function boot() {
    const count = calls.length;
    page = await start();
    await open(roots[0]);
    assert.equal(calls.length, count, 'no automatic read/write on startup');
  }
  async function restore() {
    const before = calls.length;
    await click('保存した候補を選ぶ');
    await text(target);
    await click('判定を読み込む');
    await text('読み取りのみ。判定は進めていません。');
    assert.deepEqual(calls.slice(before), ['list', 'read']);
  }
  async function verdict(result, reason, label) {
    await select('今回の結果', result);
    await field('根拠・理由').fill(reason);
    await click(label + 'を確定');
  }
  // Deterministic collision fixture in this disposable browser page only.
  async function reuseNumber(label, number) {
    await button(label).evaluate((button, receipt) => {
      const original = crypto.randomUUID;
      crypto.randomUUID = () => { crypto.randomUUID = original; return receipt; };
      button.click();
    }, number);
  }
  async function change(answer) {
    await click('変更後の版を追加…');
    await select('対象の状態', 'candidate');
    await field('候補の公開本文').fill(answer);
    await click('版を追加して判定をリセット');
  }
  const canPass = async () => byRole('combobox', '今回の結果').locator('option[value="pass"]').count();

  await boot();
  await click('新しい候補');
  const id = (await pane().innerText()).match(/候補ID: ([\da-f-]{36})/)[1];
  const stamp = v => '[[TK-END:' + id + ':v' + v + ']]';
  const path = join(state, 'storages', 'tobkiri_candidate_gates', 'candidates', id + '.json');
  const snapshot = () => [readFileSync(path), statSync(path, { bigint: true }).mtimeNs];
  await field('対象名').fill(target);
  await field('判定名（1行1件・上から順に固定）').fill(gates.join('\n'));
  await select('末尾判定', 'on');
  await select('版数の上限', '3');
  await select('対象の状態', 'waiting');
  await field('候補の公開本文').fill('合成テキスト\n' + stamp(1));
  assert(await button('手順と初版を保存').isDisabled());
  assert(!existsSync(path));
  await select('対象の状態', 'candidate');
  const oversized = 'x'.repeat(4095 - stamp(1).length) + '\n' + stamp(1) + '!';
  await field('候補の公開本文').fill(oversized);
  assert.equal((await field('候補の公開本文').inputValue()).length, 4097);
  assert(await button('手順と初版を保存').isDisabled(), 'never silently truncate a candidate at its marker');
  await field('候補の公開本文').fill('合成テキスト\n' + stamp(1));
  await click('手順と初版を保存');
  await text('判定対象：末尾マーカー');
  await text('今回の末尾に一致（内容は未検証）');
  assert(!(await pane().innerText()).includes('TK-END'));
  await select('今回の結果', 'pass');
  assert(await button('合格を確定').isDisabled());
  await field('根拠・理由').fill('一度だけ最終行にある');
  const before = calls.length;
  await button('合格を確定').dblclick();
  await text('判定対象：表記');
  assert.deepEqual(calls.slice(before), ['record']);
  const afterMarker = snapshot();
  const prior = JSON.parse(afterMarker[0]).record.book.versions[0].log[0].receipt;
  await select('今回の結果', 'unknown');
  await field('根拠・理由').fill('別の判定では同じ受付番号を使えない');
  await reuseNumber('結果不明を確定', prior);
  await text('使用済みの受付番号です。送信していません。');
  assert.deepEqual(calls.slice(before), ['record'], 'no request with a receipt known to belong to another decision');
  await restore();
  await text('判定対象：表記');
  assert.deepEqual(snapshot(), afterMarker);
  console.log('PASS known receipt reused for a different decision blocked before sending; list/read restores the actual gate');
  await verdict('pause', '合成表記の確認待ち', '中断');
  await text('中断。再開後も同じ項目です。');
  assert.equal(await canPass(), 0);
  console.log('PASS opt-in suffix for v1; tool wait not eligible, no marker in public display, one recorded pass despite double click, separate pause');
  await open(roots[1]);
  await click('保存した候補を選ぶ');
  await text('保存した候補はありません。');
  await page.close();
  await stop();
  const first = snapshot();
  await boot();
  await restore();
  assert.deepEqual(snapshot(), first, 'read-only Host restart');
  await text(id);
  await text('中断。再開後も同じ項目です。');
  await pane().getByText('中断の根拠', { exact: true }).click();
  await text('合成表記の確認待ち');
  await verdict('resume', '合成情報が揃った', '再開');
  await text('版 1 / 3 · 未判定');
  await text('判定対象：表記');
  await verdict('pass', '表記が揃う', '合格');
  await text('判定対象：読みやすさ');
  const startCalls = calls.length;
  loseNext = true;
  await verdict('pass', '合成本文を確認', '合格');
  await pane().getByRole('alert').waitFor();
  await click('保存状態を照合');
  await text('受付番号を照合しました。再送はしていません。');
  await text('版 1 / 3 · 全項目に手動合格');
  assert.deepEqual(calls.slice(startCalls), ['record', 'read']);
  console.log('PASS second Session empty, Host restart retains pause/reasons without writes; deliberate resume and final pass; dropped reply read back, no automatic retry');
  await change('改訂されたテキスト\n' + stamp(1));
  await text('版 2 / 3 · 未判定');
  await text('別の候補または版のマーカー');
  assert.equal(await canPass(), 0);
  assert(!(await pane().innerText()).includes('手動合格'));
  await verdict('revise', '旧版のマーカー', '要修正');
  await text('要修正。新しい版が必要です。');
  await change('確認用の第三案\n' + stamp(3));
  await text('版 3 / 3 · 未判定');
  await text('版数の上限に達しました。');
  await text('判定対象：末尾マーカー');
  assert.equal(await canPass(), 1);
  assert.equal(await button('変更後の版を追加…').count(), 0);
  await verdict('unknown', '前回結果の受領が不確定', '結果不明');
  await text('結果不明。再判定できません。');
  assert.equal(await canPass(), 0);
  await verdict('cancel', 'この資料では終了', '取消');
  await text('版 3 / 3 · 取消済み');
  assert.equal(await pane().getByRole('combobox').count(), 0);
  console.log('PASS v2 fails stale marker and inherits no prior pass; v3 rechecks first gate, version cap, unknown blocks pass, explicit cancel');
  await page.close();
  await stop();
  const final = snapshot();
  await boot();
  await restore();
  assert.deepEqual(snapshot(), final);
  await text('版 3 / 3 · 取消済み');
  await pane().getByText('結果不明の根拠', { exact: true }).click();
  await text('前回結果の受領が不確定');
  await pane().getByText('過去の版 1（現版に無効）', { exact: true }).click();
  await text('版 1 / 3 · 全項目に手動合格');
  await pane().getByText('過去の版 2（現版に無効）', { exact: true }).click();
  await text('版 2 / 3 · 要修正');
  assert.equal(await pane().getByRole('combobox').count(), 0);
  console.log('PASS second restart preserves cancel and immutable per-version evidence; old pass only inside historical v1');
  // A new editor has no local book against which to detect a collision.
  // The Host rejects it; merely finding the same ID at readback is not proof.
  await click('保存した候補を選ぶ');
  await button('判定を読み込む').waitFor();
  await reuseNumber('新しい候補', id);
  await text('候補ID: ' + id);
  await field('対象名').fill(target);
  await field('判定名（1行1件・上から順に固定）').fill(gates.join('\n'));
  await select('末尾判定', 'on');
  await select('版数の上限', '3');
  await select('対象の状態', 'candidate');
  await field('候補の公開本文').fill('同じ候補IDで異なる本文\n' + stamp(1));
  const collision = calls.length;
  await click('手順と初版を保存');
  await pane().getByRole('alert').waitFor();
  await click('保存状態を照合');
  await text('今回の保存を確認できません。');
  assert(!(await pane().innerText()).includes('受付番号を照合しました'));
  assert.equal(await pane().getByRole('combobox').count(), 0);
  assert.deepEqual(calls.slice(collision), ['create', 'read']);
  assert.deepEqual(snapshot(), final);
  await restore();
  await text('版 3 / 3 · 取消済み');
  console.log('PASS same candidate ID and plan with different body not confirmed on readback; no retry, old pass not revived');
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
