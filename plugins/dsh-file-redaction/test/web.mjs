// Optional: use the published DSH Web app with a disposable synthetic profile.
// Nothing is attached or sent; only synthetic in-memory File objects are used.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

assert(process.env.DSH_RUNTIME, 'Set DSH_RUNTIME to an isolated DSH npm prefix');
const modules = resolve(process.env.DSH_RUNTIME, 'node_modules');
const manifest = join(modules, '@deepseek-ai/dsh/package.json');
assert.equal(JSON.parse(await readFile(manifest)).version, '0.3.0-rc.1');
const { initProfile } = await import(pathToFileURL(createRequire(manifest).resolve('@deepseek-ai/dsh-app-boot')));
const { chromium } = createRequire(import.meta.url)('playwright');
const home = await mkdtemp(join(tmpdir(), 'redaction-test-'));
const blocked = join(home, 'blocked');
let host, browser;
try {
  const id = 'dsh-tobkiri-file-redaction';
  const dir = join(home, 'profiles', 'web');
  initProfile(dir, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', id]);
  await mkdir(join(dir, 'node_modules'), { recursive: true });
  await symlink(modules, join(home, 'node_modules'), 'junction');
  await symlink(resolve(import.meta.dirname, '..'), join(dir, 'node_modules', id), 'junction');
  await writeFile(join(dir, 'cordis.patch.yml'), JSON.stringify([
    { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
  ]));
  const project = join(home, 'empty');
  await mkdir(project);
  host = spawn(process.execPath, [join(modules, '@deepseek-ai/dsh/lib/bin.js'),
    '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    cwd: project, stdio: ['ignore', 'pipe', 'pipe'],
    env: { HOME: home, DSH_HOME: home, PATH: process.env.PATH, DSH_TEST_BLOCKED: blocked,
      DSH_TELEMETRY_DISABLED: '1', NODE_OPTIONS: '--import=' + new URL('loopback.mjs', import.meta.url).href },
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
  const context = await browser.newContext({ locale: 'ja-JP', acceptDownloads: true });
  const marker = 'SAMPLE36';
  let outside = 0, requests = 0, frames = 0, errors = 0, watching = false, downloads = 0;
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
  const open = page.getByRole('button', { name: '添付前の伏せ字', exact: true });
  await open.click();
  const frame = page.frameLocator('iframe[title="ローカル点検"]');
  const button = name => frame.getByRole('button', { name, exact: true });
  const pick = async (text, repeat = false) => {
    const picker = page.waitForEvent('filechooser');
    await button(repeat ? '同じファイルを選んで照合' : 'ファイルを選択').click();
    await (await picker).setFiles({ name: 'sample.log', mimeType: 'text/plain', buffer: Buffer.from(text) });
  };
  const sample = 'test\r\ntoken=SAMPLE36\r\nreview me\r\n';
  const status = frame.getByRole('status');
  const save = button('伏せ字版だけを保存');
  const mark = frame.getByLabel('3 行目を伏せる');
  await button('ファイルを選択').waitFor();
  await wait(1200);
  watching = true;
  await pick(sample);
  await mark.waitFor();
  assert.equal(await page.evaluate(() => document.querySelector('iframe[title="ローカル点検"]').contentDocument), null);
  assert(!(await frame.locator('body').innerHTML()).includes(marker));
  await button('取り消して消去').click();
  await status.filter({ hasText: '取り消し' }).waitFor();
  assert.equal(await frame.locator('#list label').count(), 0);
  await pick(sample);
  await pick(sample.replace('36', '37'), true);
  await status.filter({ hasText: '一致しません' }).waitFor();
  assert.equal(downloads, 0);
  await pick(sample);
  await mark.check();
  await pick(sample, true);
  await status.filter({ hasText: '選び直したファイルと一致' }).waitFor();
  assert(await save.isDisabled());
  await frame.locator('#consent').check();
  const pending = page.waitForEvent('download');
  await save.click();
  const file = await pending;
  assert.equal(file.suggestedFilename(), 'redacted-copy.txt');
  assert.equal(await readFile(await file.path(), 'utf8'), 'test\r\n[REDACTED]\r\n[REDACTED]\r\n');
  await file.delete();
  await button('ファイルを選択').waitFor();
  assert.equal(await frame.locator('#list label').count(), 0);
  assert.equal(await frame.locator('#file').evaluate(el => el.files.length), 0);
  await page.getByRole('button', { name: '閉じて破棄', exact: true }).click();
  await page.locator('iframe[title="ローカル点検"]').waitFor({ state: 'detached' });
  watching = false;
  assert(!output.includes(marker) && !existsSync(blocked));
  assert.deepEqual({ outside, requests, frames, errors, downloads },
    { outside: 0, requests: 0, frames: 0, errors: 0, downloads: 1 });
  console.log('PASS: official DSH Web, cancel, stale selection, redacted-only download, no outgoing HTTP/WS');
} finally {
  await browser?.close();
  if (host && host.exitCode === null) {
    host.kill('SIGINT');
    for (let i = 0; i < 60 && host.exitCode === null && host.signalCode === null; i++) await wait(100);
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGTERM');
  }
  await rm(home, { recursive: true, force: true });
}
