// Real React and a fresh, offline Chromium page. DSH services are fixtures;
// this does not install or connect to a DSH profile.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  const page = await browser.newPage({ offline: true });
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setContent('<main id="ui"></main>');
  // Supply the same shared React singleton the DSH client loader provides.
  await page.evaluate(() => { window.modules = {}; });
  for (const [name, file] of [['react', 'react'], ['scheduler', 'scheduler'],
    ['react-dom', 'react-dom'], ['react-dom/client', 'react-dom-client']]) {
    const dir = dirname(require.resolve(name.split('/')[0] + '/package.json'));
    const js = readFileSync(join(dir, 'cjs', file + '.production.js'), 'utf8');
    await page.addScriptTag({ content: '(function(exports, require){\n' + js +
      '\n})(modules["' + name + '"] = {}, name => modules[name]);' });
  }
  await page.evaluate(() => {
    window.__ModuleLoader__ = { load: row => { window.plugin = row.factory(name => window.modules[name]); } };
  });
  await page.addScriptTag({ content: readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8') });
  await page.evaluate(() => {
    const commands = new Map(), slots = new Map(), stops = [];
    const sessions = { phase: 'ready', ids: ['s', 'b', 'archived'], byId: {
      s: { displayTitle: 'Alpha', retainedBy: { mainView: 1 } },
      b: { displayTitle: 'Beta' }, archived: { displayTitle: 'Hidden' },
    } };
    const state = { phase: 'ready', state: 'idle', archivedSessionIds: ['archived'],
      items: Array.from({ length: 26 }, (_, i) => ({ workspaceId: 'w' + i, title: 'Space ' + i })) };
    const ctx = {
      inject: (_, f) => f(ctx), effect: f => stops.push(f()),
      reflect: { provide: (key, value) => { ctx[key] = value; } },
      on: (name, fn) => { if (name === 'connection/reset') window.reset = fn; },
      sessions: { list: { getSnapshot: () => sessions } }, workspaces: { list: { getSnapshot: () => state } },
      commandUi: { register(o) { commands.set(o.name, o); return () => commands.delete(o.name); } },
      slots: {
        inject: (_, cb) => cb(),
        register(o, Component) {
          const key = o.name + '/' + o.id;
          slots.set(key, window.modules.react.createElement(Component, { key, ...o.inject('s') }));
          return () => slots.delete(key);
        },
      },
    };
    window.plugin.apply(ctx);
    const items = [{ id: 'blocked', label: 'Locked', disabledReason: 'Unavailable' },
      { id: 'allowed', label: '<b>Plain</b>' }];
    const remove = ctx.tobkiriPickers.register({
      id: 'example', source: 'people', action: 'choose', mode: 'single',
      label: 'Reviewers', command: 'tb-example', surfaces: [],
    }, {
      sources: new Map([['people', { type: 'reviewer', search: async () => ({ items }),
        resolve: async ({ ids }) => items.filter(item => ids.includes(item.id)) }]]),
      actions: new Map([['choose', { type: 'reviewer', source: 'people', mode: 'single',
        allowed: target => target === 's', commit: ({ value }) => { window.chosen = value; return true; } }]]),
    });
    stops.push(remove);
    window.commands = commands;
    window.stores = { sessions, state };
    const root = window.modules['react-dom/client'].createRoot(document.getElementById('ui'));
    root.render([...slots.values()]);
    window.stop = () => { root.unmount(); stops.reverse().forEach(stop => stop()); return [commands.size, slots.size]; };
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const input = page.getByRole('searchbox');
  const dialog = page.getByRole('dialog');
  const press = name => page.keyboard.press(name);
  const activate = async name => { await button(name).focus(); await press('Enter'); };
  const focused = element => element.evaluate(node => node === document.activeElement);

  const composer = page.locator('#ui button').nth(1);
  await composer.focus();
  await press('Enter');
  assert.ok(await focused(input));
  assert.equal(await page.getByRole('checkbox').count(), 2);
  await input.fill('bet');
  await press('ArrowDown');
  await press('Space');
  assert.ok(await page.getByRole('checkbox', { name: 'Beta' }).isChecked());
  await activate('確定');
  assert.ok(await focused(composer));
  assert.match(await composer.getAttribute('aria-label'), /Beta/);
  assert.equal(await dialog.count(), 0);

  await page.evaluate(() => window.commands.get('tb-threads').ui.run({ sessionId: 's' }));
  assert.ok(await page.getByRole('checkbox', { name: 'Beta' }).isChecked());
  await input.fill('unused');
  assert.equal(await page.getByRole('checkbox').count(), 0);
  await press('Escape');
  assert.ok(await focused(composer));

  const settings = page.locator('#ui button').first();
  await settings.focus();
  await press('Enter');
  assert.equal(await page.getByRole('radio').count(), 25);
  await activate('さらに表示');
  assert.equal(await page.getByRole('radio').count(), 26);
  await input.fill('space 25');
  await press('Enter');
  await activate('確定');
  assert.match(await settings.getAttribute('aria-label'), /Space 25/);
  await page.evaluate(() => window.commands.get('tb-example').ui.run({ sessionId: 's' }));
  assert.ok(await page.getByRole('radio', { name: /Unavailable/ }).isDisabled());
  assert.equal(await page.locator('dialog b').count(), 0);
  await press('Tab');
  assert.ok(await focused(page.getByRole('radio', { name: '<b>Plain</b>' })));
  await press('Space');
  await activate('確定');
  assert.deepEqual(await page.evaluate(() => window.chosen),
    { mode: 'single', value: { type: 'reviewer', id: 'allowed' } });

  await page.evaluate(() => { window.stores.state.state = 'error'; });
  await settings.press('Enter');
  assert.ok(await focused(button('再試行')));
  await page.evaluate(() => { window.stores.state.state = 'idle'; });
  await activate('再試行');
  await input.fill('Space 24');
  await press('Enter');
  await page.evaluate(() => { window.stores.state.items.splice(24, 1); });
  await activate('確定');
  assert.match(await page.getByRole('alert').textContent(), /前の選択/);
  await press('Escape');
  assert.match(await settings.getAttribute('aria-label'), /Space 25/);
  await composer.press('Enter');
  await page.evaluate(() => window.reset());
  assert.equal(await dialog.count(), 0);
  assert.doesNotMatch(await composer.getAttribute('aria-label'), /Beta/);
  assert.deepEqual(await page.evaluate(() => window.stop()), [0, 0]);
  assert.deepEqual(errors, []);
  console.log('PASS: real React slots and keyboard, slash action, pagination, retry, stale rollback, cancellation, reset');
} finally { await browser.close(); }
