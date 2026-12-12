const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const build = () => execFileSync(process.execPath, [join(__dirname, 'build.mjs')], { encoding: 'utf8' });

// Only the public type, guide and keyed body. No workspace or session API.
function register(loaded, React) {
  let type, seat, Tab;
  const plugin = loaded.factory(id => {
    if (id !== 'react') throw new Error('Unexpected dependency');
    return React;
  });
  plugin.apply({
    effect: fn => fn(),
    sidebarRightTabs: { register(definition) { type = definition; } },
    slots: {
      inject: (name, fn) => fn(),
      register(fields, component) { seat = fields; Tab = component; },
    },
  });
  return { type, seat, Tab, inject: plugin.inject };
}

test('the deterministic package claims one page, no resource patterns or remotes', () => {
  const script = build();
  assert.equal(build(), script);
  assert.doesNotMatch(script, /innerHTML|location\.|localStorage|\bfetch\(|openResource|<iframe|eval\(/);
  let module;
  vm.runInNewContext(script, { window: { __ModuleLoader__: { load: m => { module = m; } } } });
  const { type, seat, Tab, inject } = register(module, {});
  assert.equal(module.id, require('./package.json').name);
  assert.deepEqual([...inject], ['slots', 'sidebarRightTabs']);
  assert.equal(type.kind, 'tobkiri-ui-compare');
  assert.equal(type.patterns, undefined);
  assert.equal(type.guide[0].title(), 'UI 案を比較');
  assert.equal(seat.name, 'sidebar.right.pane.tab');
  assert.equal(seat.key, type.id);
  assert.equal(typeof Tab, 'function');
});

// This isolates the tab in Chromium. It is not an installation test of DSH itself.
test('two selected definitions, missing input, replay after remount and stale read cancellation', {
  skip: process.env.UI_COMPARE_BROWSER !== '1' && 'set UI_COMPARE_BROWSER=1 to run with Playwright',
}, async t => {
  const browser = await require('playwright').chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, viewport: { width: 1140, height: 960 } });
  page.setDefaultTimeout(4000);
  const unexpected = [];
  page.on('request', () => unexpected.push('network'));
  page.on('pageerror', err => unexpected.push(err.name));
  await page.evaluate(() => { window.__ModuleLoader__ = { load: m => { window.loaded = m; } }; });
  await page.addScriptTag({ content: build() });
  await page.addScriptTag({ content: register.toString() });
  await page.evaluate(() => {
    let effect, cleanup;
    const { Tab } = register(window.loaded, {
      useRef: () => ({}),
      useLayoutEffect: fn => { effect = fn; },
      createElement: (tag, { ref }) => (ref.current = document.createElement(tag)),
    });
    window.mount = () => {
      cleanup?.();
      document.body.replaceChildren(Tab({ useTabInfo: () => ({ tab: { id: 'test' } }) }));
      cleanup = effect();
    };
    window.mount();
  });
  const select = (name, value) => page.getByLabel(name, { exact: true }).selectOption(value);
  const proof = async () => JSON.parse(await page.locator('details pre').last().textContent());
  const code = page.locator('textarea[readonly]');
  const importSource = (i, data) => page.locator('input[type=file]').nth(i).setInputFiles({
    name: 'synthetic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
  });
  const restore = async text => {
    if (!await code.isVisible()) await page.getByText('固定した条件と再表示').click();
    await page.getByLabel('保存した再現コード').fill(text);
    await page.getByText('コードから再表示').click();
  };
  const a = { layout: 'list', density: 'compact', titles: 'single' };
  const b = { layout: 'cards', density: 'normal', titles: 'wrap' };
  await select('予定データ', 'long');
  await select('テーマ', 'dark');
  await importSource(0, a);
  await importSource(1, b);
  await page.locator('article h2', { hasText: 'JSON' }).nth(1).waitFor();
  const saved = await code.inputValue();
  const first = await proof();
  assert.deepEqual(JSON.parse(saved), first.conditions);
  assert.deepEqual(first.conditions.sources, [a, b]);
  assert.doesNotMatch(saved, /synthetic|metrics|delta|items/);
  assert.ok(first.deltaAMinusB.truncated > 0 && first.deltaAMinusB.visible > 0);
  for (const frame of await page.locator('.frame').all()) {
    assert.deepEqual(await frame.locator('.title').allTextContents(), first.items.map(row => row.title));
    assert.deepEqual(await frame.evaluate(el => [el.offsetWidth, el.offsetHeight]), [320, 330]);
  }

  await select('予定データ', '');
  const missing = await proof();
  assert.equal(missing.items, null);
  assert.ok(missing.candidates.every(c => c.metrics === null && c.reason === 'fixture-unavailable'));
  assert.equal(missing.deltaAMinusB, null);
  assert.equal(await code.inputValue(), '');
  await page.evaluate(() => window.mount());
  await restore(saved);
  assert.deepEqual(await proof(), first);
  for (const wrong of [JSON.stringify(first), saved.replace(first.conditions.revision, 'old')]) {
    await restore(wrong);
    assert.equal((await proof()).deltaAMinusB, null);
    assert.equal(await page.locator('.event').count(), 0);
  }
  await restore(saved);
  await importSource(1, { ...b, style: 'blue' });
  await page.locator('.source-field .warning').last().waitFor();
  assert.equal((await proof()).candidates[1].metrics, null);
  await select('案 A', 'list');
  await select('案 B', 'list');
  assert.equal((await proof()).deltaAMinusB, null);

  await page.evaluate(() => {
    File.prototype.text = () => new Promise(resolve => { window.resolveRead = resolve; });
  });
  await importSource(0, a);
  await select('案 A', 'cards');
  await page.evaluate(value => window.resolveRead(JSON.stringify(value)), a);
  assert.deepEqual((await proof()).conditions.sources, ['cards', 'list']);
  assert.deepEqual(unexpected, []);
});
