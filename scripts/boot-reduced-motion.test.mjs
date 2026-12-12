// Browser test, not a runtime dependency. With Playwright + Chromium installed:
//   node --test scripts/boot-reduced-motion.test.mjs
// CHROME_BIN can point at a system Chromium. DSH_WEB_SRC can point at a trusted
// deepseek-harness/packages/client/web/src checkout to mount its real BootPage
// (Node 22.13+); otherwise use the small DOM contract fixture below.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const { chromium } = createRequire(import.meta.url)('playwright');
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const main = read('src-tauri/src/main.rs');
const plugins = read('src-tauri/src/plugins.rs');
const config = JSON.parse(read('src-tauri/tauri.conf.json'));
const splash = new URL('../src-tauri/' + config.build.frontendDist + '/index.html', import.meta.url);
assert.match(main, /WebviewUrl::App\("index\.html"\.into\(\)\)/);
assert.match(main, /\.initialization_script\(plugins::stall_watch\(\)\)/);

// Project the Rust format string, trapping only the navigation to the native
// rescue handler. In particular, don't imitate the observer in the test.
const watcher = plugins.match(/pub fn stall_watch\(\)[^]*?r#"([^]*?)"#,/)[1]
  .replaceAll('{{', '{').replaceAll('}}', '}')
  .replace('{limit}', plugins.match(/const SAID_LIMIT: usize = (\d+);/)[1])
  .replace('{verb}', plugins.match(/const STALLED: &str = "([^"]+)"/)[1])
  .replace('{scheme}', read('src-tauri/src/controls.rs').match(/const SCHEME: &str = "([^"]+)"/)[1])
  .replace('window.location.href =', 'window.lastReport =');

async function mountBoot(page) {
  const src = process.env.DSH_WEB_SRC;
  if (src) {
    const { stripTypeScriptTypes } = await import('node:module');
    const file = name => readFileSync(join(src, name), 'utf8');
    const css = file('boot-page.module.css').replace(/:global\(([^)]+)\)/g, '$1');
    const js = stripTypeScriptTypes(file('boot-page.ts'))
      .replace("import css from './boot-page.module.css'", 'const css = new Proxy({}, {get:(_, key) => key})')
      .replace('export class BootPage', 'class BootPage');
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: js + '\nwindow.boot = new BootPage(document.body)' });
    await page.evaluate(() => { boot.setTotal(2); boot.setState('first', 'active'); });
    assert.equal(await page.locator('[data-dsh-boot-spinner]').evaluate(
      el => el.style.getPropertyValue('--dsh-boot-arc')), '180deg');
    return;
  }
  // DSH 741a7ae and bb6cdc3 attach the assembled card, replacing its
  // children on failure and removing the whole overlay on success.
  await page.addStyleTag({ content: '.spinner {animation: spin .8s linear infinite} @keyframes spin {to {transform:rotate(1turn)}}' });
  await page.evaluate(() => {
    const root = document.createElement('div');
    root.dataset.dshBoot = '';
    root.innerHTML = '<div><div>HARNESS</div><div class="spinner" data-dsh-boot-spinner></div><div>Loading plugins…</div></div>';
    document.body.append(root);
    window.boot = {
      fail(message) {
        root.firstChild.innerHTML = '<div>HARNESS</div><div><div>Failed to load plugins</div><div></div></div>';
        root.firstChild.lastChild.lastChild.textContent = message;
      },
      dispose() { root.remove(); },
    };
  });
}

let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_BIN }); });
after(async () => { await browser?.close(); });

for (const reducedMotion of ['reduce', 'no-preference']) {
  const reduced = reducedMotion === 'reduce';
  const opposite = reduced ? 'no-preference' : 'reduce';

  test('desktop splash: ' + reducedMotion, async t => {
    const page = await browser.newPage({ reducedMotion });
    t.after(() => page.close());
    await page.addInitScript(() => { window.__DSH_LANG__ = 'en'; });
    await page.goto(splash.href);
    const state = () => page.evaluate(() => ({
      wave: getComputedStyle(document.querySelector('.wave i')).animationName,
      status: getComputedStyle(document.querySelector('#status')).animationName,
      progress: getComputedStyle(document.querySelector('#progress-fill')).transitionDuration,
    }));
    const still = { wave: 'none', status: 'none', progress: '0s' };
    const normal = { wave: 'wave', status: 'arrive', progress: '0.24s' };
    assert.deepEqual(await state(), reduced ? still : normal);
    if (reduced) assert.equal(await page.locator('#fly').count(), 0);
    assert.equal(await page.getByRole('status').textContent(), 'Getting ready…');
    await page.evaluate(() => { dshStatus('Starting dsh…'); dshProgress('50'); });
    assert.equal(await page.getByRole('status').textContent(), 'Starting dsh…');
    assert.equal(await page.locator('#progress-fill').evaluate(el => el.style.width), '50%');
    await page.emulateMedia({ reducedMotion: opposite });
    assert.deepEqual(await state(), reduced ? normal : still);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('.hero.built').waitFor();
    assert.equal(await page.locator('#fly').count(), 0);
    assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
    await page.emulateMedia({ reducedMotion });
    await page.evaluate(() => dshError('Failed to start', 'diagnostic', 'retry'));
    assert.equal(await page.getByRole('alert').textContent(), 'Failed to start');
    assert.equal(await page.getByRole('status').count(), 0);
    assert.ok(await page.getByRole('button', { name: 'Restart dsh' }).isVisible());
  });

  for (const failed of [false, true]) {
    test('web boot: ' + reducedMotion + (failed ? ' / failure' : ' / success'), async t => {
      const page = await browser.newPage({ reducedMotion });
      t.after(() => page.close());
      await page.addInitScript({ content: watcher });
      await page.goto('data:text/html,<body></body>');
      await mountBoot(page);
      const animation = () => page.locator('[data-dsh-boot-spinner]').evaluate(el => getComputedStyle(el).animationName);
      assert.equal(await animation(), reduced ? 'none' : 'spin');
      assert.equal(await page.getByRole('status').textContent(), 'Loading plugins…');
      await page.emulateMedia({ reducedMotion: opposite });
      assert.equal(await animation(), reduced ? 'spin' : 'none');
      await page.emulateMedia({ reducedMotion });
      assert.equal(await animation(), reduced ? 'none' : 'spin');
      assert.equal(await page.evaluate(() => window.lastReport), undefined);
      if (failed) {
        await page.evaluate(() => boot.fail('test:plugin'));
        assert.equal(await page.getByRole('alert').textContent(), 'Failed to load plugins');
        assert.equal(await page.getByRole('status').count(), 0);
        assert.equal(await page.evaluate(() => decodeURIComponent(window.lastReport)),
          'dsh-window://plugins-stalled?said=HARNESSFailed to load pluginstest:plugin');
      } else {
        await page.evaluate(() => boot.dispose());
        assert.equal(await page.locator('[data-dsh-boot]').count(), 0);
        assert.equal(await page.evaluate(() => window.lastReport), undefined);
        assert.equal(await page.locator('style').filter({ hasText: 'data-dsh-boot-spinner' }).count(), 0);
      }
    });
  }
}
