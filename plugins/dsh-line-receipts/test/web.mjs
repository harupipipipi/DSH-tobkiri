// Optional: use the published DSH Web app with a disposable synthetic profile.
// All events are synthetic: no existing LINE connection, bot, secret, or sender.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

assert(process.env.DSH_RUNTIME, 'Set DSH_RUNTIME to an isolated DSH npm prefix');
const modules = resolve(process.env.DSH_RUNTIME, 'node_modules');
const manifest = join(modules, '@deepseek-ai/dsh/package.json');
assert.equal(JSON.parse(await readFile(manifest)).version, '0.3.0-rc.1');
const { chromium } = createRequire(import.meta.url)('playwright');
const home = await mkdtemp(join(tmpdir(), 'line-receipts-'));
const blocked = join(home, 'blocked');
let host, browser;
try {
  const id = 'dsh-tobkiri-line-receipts';
  const dir = join(home, 'profiles', 'web');
  const source = resolve(import.meta.dirname, '..');
  const env = { HOME: home, DSH_HOME: home, PATH: process.env.PATH, DSH_TEST_BLOCKED: blocked,
    npm_config_cache: join(home, 'cache'), npm_config_offline: 'true', npm_config_update_notifier: 'false',
    npm_config_audit: 'false', npm_config_fund: 'false', NO_UPDATE_NOTIFIER: '1',
    DSH_TELEMETRY_DISABLED: '1', NODE_OPTIONS: '--import=' + new URL('loopback.mjs', import.meta.url).href };
  const cli = join(modules, '@deepseek-ai/dsh/lib/bin.js');
  const name = execFileSync('npm', ['pack', '--offline', '--ignore-scripts', '--silent', '--pack-destination', home],
    { cwd: source, env, encoding: 'utf8' }).trim();
  assert.equal(name, id + '-0.1.0.tgz');
  execFileSync(process.execPath, [cli, 'plugin', '--profile', 'web', 'add', '--offline', '--ignore-scripts',
    'file:' + join(home, name)], { cwd: home, env, stdio: 'pipe' });
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'package.json'))).dsh.profile.bundles,
    ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', id]);
  for (const file of ['lib/index.mjs', 'lib/client.js', 'package.json', 'cordis.patch.yml']) {
    assert.deepEqual(await readFile(join(dir, 'node_modules', id, file)), await readFile(join(source, file)));
  }
  console.log('PASS offline plugin install on DSH 0.3.0-rc.1, installed files match');
  await writeFile(join(dir, 'cordis.patch.yml'), JSON.stringify([
    { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
  ]));
  const project = join(home, 'empty');
  await mkdir(project);
  host = spawn(process.execPath, [cli,
    '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    cwd: project, stdio: ['ignore', 'pipe', 'pipe'],
    env,
  });
  let output = '', entry;
  host.stdout.on('data', b => { output += b; });
  host.stderr.on('data', b => { output += b; });
  for (let i = 0; i < 250 && host.exitCode === null; i++) {
    entry = output.match(/http:\/\/127\.0\.0\.1:\d+\/[^\s\x1b]*/)?.[0];
    if (entry) break;
    await wait(100);
  }
  assert(entry, 'Temporary host did not start');
  const origin = new URL(entry).origin;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: [
    '--disable-sync', '--disable-background-networking',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ] });
  const context = await browser.newContext({ locale: 'ja-JP', acceptDownloads: false, viewport: { width: 1280, height: 910 } });
  const marker = '@sample A';
  let outside = 0, requests = 0, frames = 0, errors = 0, watching = false, downloads = 0;
  // Clean, single-use context. Treat any worker registration as an error;
  // Playwright's serviceWorkers:block script accesses navigator in opaque frames.
  context.on('serviceworker', () => { errors++; });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin !== origin) { outside++; return route.abort(); }
    if (watching) { requests++; return route.abort(); }
    return route.continue();
  });
  await context.routeWebSocket('**/*', ws => {
    if (!ws.url().startsWith(origin.replace('http:', 'ws:') + '/')) { outside++; return ws.close(); }
    const server = ws.connectToServer();
    ws.onMessage(data => {
      if (watching) { frames++; return; }
      server.send(data);
    });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', () => errors++);
  page.on('console', message => { if (message.type() === 'error' || message.text().includes(marker)) errors++; });
  page.on('download', () => downloads++);
  await page.goto(entry).catch(() => assert.fail('Could not load local DSH'));
  const open = page.getByRole('button', { name: 'LINE 受領試験', exact: true });
  await open.click();
  const frame = page.frameLocator('iframe[title="LINE 合成イベント"]');
  const button = name => frame.getByRole('button', { name, exact: true });
  const item = id => frame.locator('#' + id);
  const start = button('受領試験を開始'), stop = button('停止して消去');
  const state = text => frame.getByRole('status').filter({ hasText: text }).waitFor();
  await start.waitFor();
  await wait(1200);
  console.log('Chromium', browser.version());
  assert.equal(await page.locator('iframe[title="LINE 合成イベント"]').evaluate(el => el.contentDocument), null);
  watching = true;
  assert(await start.isDisabled());
  assert.equal(await item('kind').inputValue(), '');
  const sample = async (action, expected, count = '1') => {
    await button(action).click();
    const first = item('log').locator('li').first();
    await first.filter({ hasText: expected }).waitFor();
    assert.equal(await first.innerText(), expected);
    assert.equal(await item('count').innerText(), count);
  };
  for (const [kind, target] of [['group', '仮想グループ A'], ['room', '仮想ルーム B']]) {
    await item('kind').selectOption(kind);
    await start.click();
    await state('試験中');
    assert((await item('status').innerText()).includes(target));
    assert(await item('kind').isDisabled());
    await sample('再配信', '元の受領がない再送', '0');
    await sample('新しいメンション', '受領（試験のみ） ・ 受領版 1');
    await sample('再配信', '再送を除外 ・ 受領版 1');
    await sample('再配信で本文が変化', '同じ識別子で内容が変化');
    await sample('別の宛先', '許可していない宛先');
    await sample('他の人へのメンション', 'ボット宛てではない');
    await sample('署名なし', '署名不一致');
    await sample('受領期限外', '受領時刻が対象外');
    assert.equal(await item('log').locator('li').count(), 6);
    assert.doesNotMatch(await frame.locator('body').innerText(), /@sample|[UCR][a-f0-9]{32}/);
    console.log('PASS', kind, 'single pinned target, one receipt, redelivery, drift, other chat and invalid deliveries');
    await stop.click();
    await state('停止中');
    assert.equal(await item('kind').inputValue(), '');
    assert.equal(await item('count').innerText(), '0');
    assert.equal(await item('log').locator('li').count(), 0);
  }
  await item('kind').selectOption('room');
  await start.click();
  await state('試験中');
  await page.getByRole('button', { name: '閉じて破棄', exact: true }).click();
  await page.locator('iframe[title="LINE 合成イベント"]').waitFor({ state: 'detached' });
  await open.click();
  await state('停止中');
  assert.equal(await item('kind').inputValue(), '');
  assert.equal(await item('count').innerText(), '0');
  watching = false;
  assert(!output.includes(marker) && !existsSync(blocked));
  assert.deepEqual({ outside, requests, frames, errors, downloads },
    { outside: 0, requests: 0, frames: 0, errors: 0, downloads: 0 });
  console.log('PASS stop and reopen: no binding, no external requests, HTTP/WS sends during checks, errors or downloads');
} finally {
  await browser?.close();
  if (host && host.exitCode === null) {
    host.kill('SIGINT');
    for (let i = 0; i < 60 && host.exitCode === null && host.signalCode === null; i++) await wait(100);
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGTERM');
  }
  await rm(home, { recursive: true, force: true });
}
