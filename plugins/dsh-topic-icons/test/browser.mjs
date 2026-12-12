// Chromium stays offline. The Web slot owner and transport are fixtures;
// the supplied summaries, profile, editor, plugin and React are real.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { withHistory } from './host.mjs';
import { withPins } from './profile.mjs';

const require = createRequire(import.meta.url);
// Optionally exercise the real upstream SessionNodeItem without copying it
// into this fork. Replace only adjacent primitives and the outer slot owner.
function upstreamRow(dir) {
  const ts = require('typescript');
  const source = readFileSync(join(dir, 'packages/client/ui-workspace/src/client/rows/Rows.tsx'), 'utf8');
  assert.equal(createHash('sha256').update(source.replaceAll('\r\n', '\n')).digest('hex'),
    'd8312d6229080ad6f616c520e7e2342a7e9929d4ce88d3dce1081dffbe581ae7');
  const { outputText } = ts.transpileModule(source, {
    fileName: 'Rows.tsx', compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React, jsxFactory: 'React.createElement', jsxFragmentFactory: 'React.Fragment' },
  });
  return '(function(exports,require,React){\n' + outputText + '\n})(window.dshRows={}, name => modules[name], modules.react)';
}
const upstream = process.env.DSH_SOURCE && upstreamRow(process.env.DSH_SOURCE);
const { chromium } = require('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const errors = [];
async function mount(port, rows, pins, writable = true) {
  const page = await browser.newPage({ offline: true });
  page.setDefaultTimeout(4000);
  page.on('pageerror', err => errors.push(err.message));
  const url = 'http://127.0.0.1:' + port + '/';
  await page.route(url, route => route.fulfill({
    contentType: 'text/html', body: '<html lang="ja"><main id="ui"></main></html>',
  }));
  await page.goto(url);
  await page.exposeFunction('applyPin', async (ops, revision) => {
    await pins.mutate(ops, revision);
    return pins.snapshot();
  });
  await page.evaluate(() => {
    window.modules = {};
    window.__ModuleLoader__ = {
      load(row) { window.plugin = row.factory(name => modules[name]); },
    };
  });
  for (const [name, file] of [['react', 'react'], ['scheduler', 'scheduler'],
    ['react-dom', 'react-dom'], ['react-dom/client', 'react-dom-client']]) {
    const dir = dirname(require.resolve(name.split('/')[0] + '/package.json'));
    const js = readFileSync(join(dir, 'cjs', file + '.production.js'), 'utf8');
    await page.addScriptTag({ content: '(function(exports, require){\n' + js +
      '\n})(modules["' + name + '"] = {}, name => modules[name]);' });
  }
  await page.addScriptTag({ content: readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8') });
  if (upstream) {
    await page.evaluate(() => {
      modules.clsx = { default: (...items) => items.filter(Boolean).join(' ') };
      modules['./Rows.module.css'] = { default: {} };
      modules['@deepseek-ai/dsh-client-ui-primitives/client'] = {
        HoverCard: ({ anchor, content }) => [anchor, content], MarqueeText: 'span',
        useHoverMarquee: () => ({}), useRowDragPreview: () => ({}),
        StateDot: ({ state }) => modules.react.createElement('i', { 'data-state': state }),
        relativeTime: () => ({ unit: 'now' }),
      };
    });
    await page.addScriptTag({ content: upstream });
  }
  await page.evaluate(({ rows, initial, writable }) => {
    const { createElement: h, useState } = modules.react;
    const slots = new Map(), stops = [], listSubs = new Set(), pinSubs = new Set();
    const subscribe = set => fn => { set.add(fn); return () => set.delete(fn); };
    let settings = { ...initial, writable, status: 'ready' };
    const form = {
      getSnapshot: () => settings, subscribe: subscribe(pinSubs),
      async mutate(ops, revision) {
        if (window.refuse) return false;
        settings = { ...settings, ...await applyPin(ops, revision) };
        for (const listener of pinSubs) listener();
        return true;
      },
    };
    const ctx = {
      effect: fn => stops.push(fn()), inject: (_, fn) => fn(ctx),
      configForms: { get: id => id === 'tobkiri-topic-icons' ? form : undefined },
      sessions: { list: { getSnapshot: () => ({ byId: rows }), subscribe: subscribe(listSubs) } },
      slots: {
        inject: (_, fn) => stops.push(fn()),
        register({ name }, component) { slots.set(name, component); return () => slots.delete(name); },
      },
    };
    plugin.apply(ctx);
    function Row({ sessionId }) {
      const [open, setOpen] = useState(false);
      const props = { sessionId };
      const menu = h('button', { onClick: () => setOpen(true) }, 'メニュー');
      const toggle = open && h(slots.get('sidebar.workspaces.session.menu.item'),
        { sessionId, useMenuOpenState: () => [open, setOpen] });
      if (window.dshRows) return h('section', { id: sessionId },
        h(dshRows.SessionNodeItem, {
          node: { ...rows[sessionId], pendingInteraction: 'approval', runningSubagentCount: 0 },
          onOpen: id => { window.opened = id; }, useSessionAccess: () => true,
          useContextMenuOpener: () => open, useContextMenu: () => ({ getTriggerProps: (_, value) => value }),
          renderFactorySlot: () => menu, t: key => key === 'status.waitingApproval' ? '承認待ち' : key,
          renderSlot: (name, p) => slots.has(name) ? h(slots.get(name), p) : null,
        }), toggle);
      return h('section', { id: sessionId },
        h('span', { role: 'status' }, '承認待ち'),
        h('button', null, rows[sessionId].title),
        h(slots.get('sidebar.session.row.trailing'), props),
        h(slots.get('sidebar.session.row.hover'), props),
        menu, toggle);
    }
    const root = modules['react-dom/client'].createRoot(document.getElementById('ui'));
    const render = () => root.render(Object.keys(rows).map(sessionId => h(Row, { sessionId, key: sessionId })));
    render();
    window.refresh = row => { rows[row.id] = row; for (const l of listSubs) l(); render(); };
    window.stop = () => {
      root.unmount();
      stops.reverse().forEach(stop => stop());
      return [slots.size, listSubs.size, pinSubs.size];
    };
  }, { rows, initial: pins.snapshot(), writable });
  return page;
}

try {
  await withHistory(h => withPins(async pins => {
    const a = await h.create('alpha'), b = await h.create('beta');
    const row = (id, title, projectionValues) => ({ id, title, projectionValues });
    h.rename('alpha', 'Python'); h.rename('beta', 'Python');
    const rows = {
      alpha: row('alpha', 'Python', h.summary('alpha')), beta: row('beta', 'Python', h.summary('beta')),
      legacy: row('legacy', 'Old', {}), bad: row('bad', 'Unsafe', { tobkiriTopicIcon: '<svg onload=oops()>' }),
    };
    let page = await mount(18101, rows, pins);
    const alpha = () => page.locator('#alpha');
    const topic = (id, value) => page.locator('#' + id).getByText('話題：' + value, { exact: true }).waitFor();
    const icon = id => page.locator('#' + id + ' svg path').getAttribute('d');
    const key = async locator => { await locator.focus(); await page.keyboard.press('Enter'); };
    const menu = () => key(alpha().getByRole('button', { name: 'メニュー' }));
    const item = name => alpha().getByRole('menuitem', { name });
    const close = async () => {
      assert.deepEqual(await page.evaluate(() => stop()), [0, 0, 0]);
      await page.close();
    };
    await topic('alpha', 'コード'); await topic('bad', '会話'); await topic('legacy', '会話');
    const code = await icon('alpha');
    assert.equal(await icon('bad'), await icon('legacy'));
    assert.notEqual(await icon('bad'), code);
    assert.equal(await page.locator('svg[aria-hidden=true][focusable=false] path').count(), 4);
    assert.equal(await page.locator('[onload]').count(), 0);
    assert.deepEqual(pins.snapshot().value, { pins: {} });
    await menu();
    await page.evaluate(() => { window.refuse = true; });
    await key(item('「コード」アイコンを固定'));
    await item(/未保存/).waitFor();
    assert.deepEqual(pins.snapshot().value, { pins: {} });
    await page.evaluate(() => { window.refuse = false; });
    await key(item(/再試行/));
    await page.getByRole('menuitem').waitFor({ state: 'detached' });
    const entries = Object.entries(pins.snapshot().value.pins);
    assert.equal(entries.length, 1);
    assert.match(entries[0][0], /^[a-f0-9]{64}$/);
    assert.equal(entries[0][1], 'code');
    for (const id of ['alpha', 'beta']) {
      h.rename(id, '議事録');
      rows[id] = row(id, '議事録', h.summary(id));
      await page.evaluate(value => refresh(value), rows[id]);
    }
    await topic('alpha', 'コード'); await topic('beta', '文書');
    assert.equal(await icon('alpha'), code);
    assert.notEqual(await icon('beta'), code);
    const title = upstream ? alpha().getByRole('treeitem', { name: /承認待ち.*議事録/ })
      : alpha().getByRole('button', { name: '議事録', exact: true });
    await title.focus();
    assert.ok(await title.evaluate(n => document.activeElement === n));
    if (upstream) {
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => window.opened), 'alpha');
      assert.equal(await title.locator('[data-state=warning]').count(), 1);
    } else {
      assert.equal(await alpha().getByRole('status').textContent(), '承認待ち');
    }
    await close();
    await h.restart(); await pins.restart();
    rows.alpha.projectionValues = h.cached(a); rows.beta.projectionValues = h.cached(b);
    page = await mount(18102, rows, pins);
    await topic('alpha', 'コード'); await topic('beta', '文書');
    assert.equal(await icon('alpha'), code);
    await menu(); await key(item('話題アイコンを自動に戻す'));
    await topic('alpha', '文書');
    assert.equal(await icon('alpha'), await icon('beta'));
    assert.deepEqual(pins.snapshot().value, { pins: {} });
    await close();
    await pins.restart();
    page = await mount(18103, rows, pins, false);
    await topic('alpha', '文書'); await menu();
    assert.equal(await page.getByRole('menuitem').count(), 0);
    await close();
  }));
  assert.deepEqual(errors, []);
  console.log('PASS:', upstream ? 'DSH SessionNodeItem' : 'fixture row',
    'with DSH Host and settings, keyboard pin/refusal, rename, cross-port restart, clear, isolation, fallback, status and teardown');
} finally {
  await browser.close();
}
