// Optional: use the published DSH Web app with a disposable synthetic profile.
// All media are fixed synthetic fixtures; no key, account or existing profile.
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
const home = await mkdtemp(join(tmpdir(), 'media-preflight-'));
const blocked = join(home, 'blocked');
let host, browser;
try {
  const id = 'dsh-tobkiri-media-preflight';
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
  for (const file of ['lib/index.js', 'lib/client.js', 'package.json', 'cordis.patch.yml']) {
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
  const marker = 'SYNTHETIC_119';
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
  const open = page.getByRole('button', { name: '生成 API の事前確認', exact: true });
  await open.click();
  const frame = page.frameLocator('iframe[title="媒体別のローカル試験"]');
  const button = name => frame.getByRole('button', { name, exact: true });
  const item = id => frame.locator('#' + id);
  const run = button('ローカルで試す');
  const review = button('リクエスト形式を確認');
  const state = text => frame.getByRole('status').filter({ hasText: text }).waitFor();
  await review.waitFor();
  await wait(1400);
  console.log('Chromium', browser.version());
  assert.equal(await page.locator('iframe[title="媒体別のローカル試験"]').evaluate(el => el.contentDocument), null);
  watching = true;
  assert(await run.isDisabled());
  assert.equal(await item('task').inputValue(), '');
  await review.click();
  await state('確認してください');
  for (const [task, model, tag, mime] of [
    ['image', 'fal-ai/flux/schnell', 'img', 'image/png'],
    ['video', 'fal-ai/ltx-video', 'video', 'video/webm'],
    ['music', 'fal-ai/stable-audio', 'audio', 'audio/wav'],
    ['music', 'stable-audio-2.5', 'audio', 'audio/wav'],
  ]) {
    if (await item('task').inputValue() !== task) {
      await item('task').selectOption(task);
      assert.equal(await item('model').inputValue(), '');
    }
    await item('model').selectOption(model);
    await item('prompt').fill(marker);
    await review.click();
    const details = await item('details').textContent();
    assert(details.includes(model) && !details.includes(marker));
    await item('option').fill('2');
    assert(await run.isDisabled());
    await review.click();
    await item('status').evaluate(node => {
      const seen = node.phases = [];
      const observer = new MutationObserver(() => {
        for (const step of ['受理', '実行中', '試験完了']) {
          if (!node.textContent.includes(step)) continue;
          seen.push([step, Boolean(document.querySelector('#preview > :not([hidden])'))]);
          if (step === '試験完了') observer.disconnect();
        }
      });
      observer.observe(node, { childList: true });
    });
    await run.click();
    await state('試験完了');
    assert.deepEqual(await item('status').evaluate(node => node.phases),
      [['受理', false], ['実行中', false], ['試験完了', true]]);
    assert(await run.isDisabled());
    const player = frame.locator('#preview ' + tag);
    await player.waitFor();
    assert(await player.evaluate(el => el.src.startsWith('blob:') && (el.paused ?? true)));
    assert((await item('status').innerText()).includes(mime));
    console.log('PASS decoded', model, mime, await player.evaluate(el =>
      el.naturalWidth ? [el.naturalWidth, el.naturalHeight] : [el.videoWidth || 0, el.videoHeight || 0, el.duration]));
    await item('option').fill('1');
    assert.equal(await frame.locator('#preview > *').count(), 0);
  }
  await review.click();
  await run.click();
  await button('試験を取消').click();
  await wait(950);
  await state('取り消し');
  assert(await run.isDisabled());
  for (const [kind, text] of [['auth', '認証'], ['limit', '上限'], ['retired', '提供終了'],
    ['lost', '結果不明'], ['format', '形式']]) {
    await item('scenario').selectOption(kind);
    await review.click();
    await run.click();
    await state(text);
    assert.equal(await frame.locator('#preview > *').count(), 0);
    assert(await run.isDisabled());
  }
  console.log('PASS no results on cancellation, auth, quota, expiry, uncertain, wrong format');
  await page.getByRole('button', { name: '閉じて破棄', exact: true }).click();
  await page.locator('iframe[title="媒体別のローカル試験"]').waitFor({ state: 'detached' });
  await open.click();
  await review.waitFor();
  assert.equal(await item('prompt').inputValue(), '');
  assert.equal(await item('task').inputValue(), '');
  assert.equal(await frame.locator('#preview > *').count(), 0);
  watching = false;
  assert(!output.includes(marker) && !existsSync(blocked));
  assert.deepEqual({ outside, requests, frames, errors, downloads },
    { outside: 0, requests: 0, frames: 0, errors: 0, downloads: 0 });
  console.log('PASS reset, no external requests, outgoing HTTP/WS during tests, errors or downloads');
} finally {
  await browser?.close();
  if (host && host.exitCode === null) {
    host.kill('SIGINT');
    for (let i = 0; i < 60 && host.exitCode === null && host.signalCode === null; i++) await wait(100);
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGTERM');
  }
  await rm(home, { recursive: true, force: true });
}
