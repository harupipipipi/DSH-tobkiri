// Offline fault injection. DSH services are fixtures; React, keyboard
// interaction, native dialog, file chooser and download use Chromium.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });

try {
  const page = await browser.newPage({ offline: true, viewport: { width: 880, height: 760 } });
  page.setDefaultTimeout(3500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const url = 'http://127.0.0.1:18211/';
  await page.route(url, route => route.fulfill({ contentType: 'text/html', body: '<main id="stage"></main>' }));
  await page.goto(url);
  await page.evaluate(() => {
    window.modules = {};
    window.__ModuleLoader__ = { load: row => { window.plugin = row.factory(name => modules[name]); } };
  });
  for (const [name, file] of [['react', 'react'], ['scheduler', 'scheduler'],
    ['react-dom', 'react-dom'], ['react-dom/client', 'react-dom-client']]) {
    const dir = dirname(require.resolve(name.split('/')[0] + '/package.json'));
    const js = readFileSync(join(dir, 'cjs', file + '.production.js'), 'utf8');
    await page.addScriptTag({ content: '(function(exports, require){\n' + js +
      '\n})(modules["' + name + '"] = {}, name => modules[name]);' });
  }
  await page.addScriptTag({ content: readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8') });
  await page.evaluate(() => {
    function store(value) {
      const subscribers = new Set();
      return {
        getSnapshot: () => value,
        subscribe(f) { subscribers.add(f); return () => subscribers.delete(f); },
        update(fields) { value = { ...value, ...fields }; for (const f of subscribers) f(); },
        count: () => subscribers.size,
      };
    }
    const sessions = store({ phase: 'ready', ids: ['test-session', 'ignored'],
      byId: { 'test-session': { id: 'test-session', title: 'Synthetic private title' },
        get ignored() { throw Error('unselected history read'); } } });
    const spaces = store({ phase: 'ready', state: 'idle', archivedSessionIds: [] });
    const settings = store({ status: 'ready', writable: true, value: { layout: '{invalid' }, revision: 0 });
    window.fail = true;
    window.writes = 0;
    settings.mutate = async ([op], expected) => {
      const state = settings.getSnapshot();
      if (expected !== state.revision || op.path.join('.') !== 'layout') throw Error('stale');
      window.writes++;
      if (window.fail) throw Error('disk full');
      settings.update({ value: { layout: op.value }, revision: expected + 1 });
      return true;
    };
    const slots = new Map();
    const ctx = {
      sessions: { list: sessions }, workspaces: { list: spaces },
      uiWorkspace: { openSession: id => { window.opened = id; } },
      configForms: { get: id => id === 'tobkiri-history-groups' ? settings : undefined },
      slots: { inject: (_, fn) => fn(), register: ({ name }, component) => slots.set(name, component) },
      inject: (_, fn) => fn(ctx),
    };
    window.settings = settings;
    window.spaces = spaces;
    plugin.apply(ctx);
    const h = modules.react.createElement;
    const root = modules['react-dom/client'].createRoot(document.getElementById('stage'));
    root.render(h('div', null,
      h(slots.get('sidebar.footer.action'), { wide: true }),
      h(slots.get('sidebar.workspaces.session.menu.item'), { sessionId: 'test-session', useMenuOpenState: () => [true, () => {}] }),
      h(slots.get('shell.overlay'))));
    window.cleanup = () => { root.unmount(); return [settings.count(), sessions.count(), spaces.count()]; };
  });

  const dialog = page.getByRole('dialog');
  const button = name => dialog.getByRole('button', { name, exact: true });
  const status = text => dialog.getByRole('status').filter({ hasText: text }).waitFor();
  const press = async control => { await control.focus(); await page.keyboard.press('Enter'); };
  const activate = name => press(button(name));
  const state = () => page.evaluate(() => settings.getSnapshot().value.layout);
  await press(page.getByRole('menuitem'));
  await status('読み取れません');
  await activate('初期化'); await activate('キャンセル');
  assert.equal(await state(), '{invalid');
  await activate('初期化'); await activate('確認して続ける');
  assert.equal(await page.evaluate(() => writes), 0);
  await dialog.getByText('Synthetic private title').waitFor();
  await dialog.getByLabel('グループ名', { exact: true }).fill('Research');
  await activate('作成');
  const target = dialog.getByLabel('移動先');
  await target.focus(); await page.keyboard.press('End'); await page.keyboard.press('Enter');
  await activate('移動');
  await status('未保存');
  await activate('保存');
  await status('保存できませんでした');
  assert.equal(await state(), '{invalid');
  const saveFile = page.waitForEvent('download');
  await activate('配置を書き出す');
  const download = await saveFile;
  const file = readFileSync(await download.path(), 'utf8');
  assert.doesNotMatch(file, /Synthetic|private title|test-session|ignored/);
  assert.equal(JSON.parse(file).items.length, 2);
  await page.evaluate(() => { window.fail = false; });
  await activate('保存を再試行'); await status('保存版 1');
  await activate('▾ Research');
  await dialog.getByLabel('新しいグループ名').fill('Notes');
  await activate('改名');
  await page.evaluate(() => {
    settings.update({ revision: 2, value: { layout: JSON.stringify({ schema: 1, version: 2, items: [] }) } });
  });
  await status('別のウィンドウ');
  assert.ok(await button('保存').isDisabled());
  assert.ok(await button('▾ Notes').isVisible());
  await activate('編集中の版を採用'); await activate('確認して続ける');
  assert.equal(JSON.parse(await state()).version, 2);
  await activate('保存'); await status('保存版 3');
  await activate('▾ Notes'); await activate('グループを削除'); await activate('確認して続ける');
  await activate('配置を元に戻す');
  assert.ok(await button('▾ Notes').isVisible());
  await dialog.locator('input[type=file]').setInputFiles({ name: 'layout.json', mimeType: 'application/json', buffer: Buffer.from(file) });
  await activate('確認して続ける'); await activate('保存'); await status('保存版 4');
  assert.ok(await button('▾ Research').isVisible());
  await page.evaluate(() => spaces.update({ archivedSessionIds: ['test-session'] }));
  await button('・Synthetic private title').waitFor({ state: 'detached' });
  assert.equal(JSON.parse(await state()).items.length, 2);
  await page.evaluate(() => spaces.update({ archivedSessionIds: [] }));
  await activate('・Synthetic private title');
  await activate('会話を開く');
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.opened), 'test-session');
  assert.deepEqual(await page.evaluate(() => cleanup()), [0, 0, 0]);
  assert.deepEqual(errors, []);
  console.log('PASS: keyboard, guarded reset, unsaved retry/export, stale revision, restore/undo and visibility');
} finally { await browser.close(); }
