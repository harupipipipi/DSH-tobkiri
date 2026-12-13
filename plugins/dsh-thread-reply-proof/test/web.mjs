// Optional: use the published DSH Web app with a disposable synthetic profile.
// All events are synthetic: no existing Slack/Discord connection, bot, secret, or sender.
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
const home = await mkdtemp(join(tmpdir(), 'thread-reply-proof-'));
const blocked = join(home, 'blocked');
let host, browser;
try {
  const id = 'dsh-tobkiri-thread-reply-proof';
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
  const marker = 'trial-input';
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
  const open = page.getByRole('button', { name: 'スレッド返信の検証', exact: true });
  await open.click();
  const panel = page.getByRole('dialog', { name: 'スレッド返信の検証', exact: true });
  const button = name => panel.getByRole('button', { name, exact: true });
  const choice = name => panel.getByRole('combobox', { name });
  const select = choice('試験先');
  const state = text => panel.getByRole('status').filter({ hasText: text }).waitFor();
  const confirm = button('この宛先に一度だけ模擬返信');
  const receive = button('合成メッセージを受信');
  const again = button('同じ投稿を再受信');
  await state('未登録');
  await wait(1200);
  console.log('Chromium', browser.version());
  watching = true;
  assert(await button('登録').isDisabled());
  assert.equal(await select.inputValue(), '');
  for (const [name, target, condition, expected, attempts] of [
    ['slackThread', '0000000000.000011', 'matched', '宛先と結果が一致', 1],
    ['slackParent', '0000000000.000022', 'matched', '宛先と結果が一致', 1],
    ['discordThread', 'trial-thread-1', 'matched', '宛先と結果が一致', 1],
    ['discordChannel', 'trial-channel-A', 'matched', '宛先と結果が一致', 1],
    ['slackThread', '0000000000.000011', 'other-thread', '返信権限なし', 0],
    ['discordThread', 'trial-thread-1', 'send', '返信権限なし', 0],
    ['slackParent', '0000000000.000022', 'generation', '版が変化', 0],
    ['discordThread', 'trial-thread-1', 'missing', '送信先が不明', 0],
    ['slackThread', '0000000000.000011', 'expired', '有効期限切れ', 0],
    ['discordChannel', 'trial-channel-A', 'unavailable', '利用不可', 0],
    ['slackThread', '0000000000.000011', 'timeout', '結果不明', 1],
    ['discordThread', 'trial-thread-1', 'drift', '結果不明', 1],
    ['slackParent', '0000000000.000022', 'refused', '拒否されました', 1],
  ]) {
    await select.selectOption(name);
    await button('登録').click();
    assert(await select.isDisabled());
    await state('登録済み ・ 未受信');
    assert.equal(await confirm.count(), 0);
    await receive.click();
    await state('受付済み ・ 返信の確認待ち ・ 試行 0 回');
    assert(await receive.isDisabled());
    assert((await panel.innerText()).includes(target));
    const ticket = JSON.parse(await panel.locator('pre').textContent());
    assert.equal(ticket.route, name);
    assert.equal(ticket.authority.binding.chat, ticket.chat);
    assert.equal(ticket.authority.binding.thread, ticket.options.thread);
    assert((await panel.innerText()).includes(ticket.authority.scopes.join(' / ')));
    assert.equal(ticket.request.thread_ts ?? ticket.request.channel_id, target);
    assert(!('referrer' in ticket.options));
    await again.click();
    await state('重複受信を除外');
    assert.deepEqual(JSON.parse(await panel.locator('pre').textContent()), ticket);
    await choice('確定時の条件').selectOption(condition);
    await confirm.click();
    await state(expected);
    await state('試行 ' + attempts + ' 回');
    assert(await confirm.isDisabled());
    await again.click();
    await state('重複受信を除外');
    await state(expected);
    await state('試行 ' + attempts + ' 回');
    assert(await confirm.isDisabled());
    assert(!((await panel.innerText()).includes(marker)));
    console.log('PASS', name, condition, expected, 'attempts', attempts, 'no repeat');
    await button('試験をリセット').click();
    await state('未登録');
    assert.equal(await select.inputValue(), '');
  }
  await select.selectOption('discordThread');
  await button('登録').click();
  await receive.click();
  await button('閉じて破棄').click();
  await panel.waitFor({ state: 'detached' });
  await open.click();
  await state('未登録');
  assert.equal(await select.inputValue(), '');
  assert.equal(await confirm.count(), 0);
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
