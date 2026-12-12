// Optional browser test, see README. No DSH runtime, login or remote server.
// React, the plugin, its HTTP handler and SQLite are real; Cordis supplies
// just the registration seams and the clicked guide's session-bound props.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { isolatedHome, serve } from './host-fixture.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const client = fileURLToPath(new URL('../lib/client.js', import.meta.url));
const modules = [
  ['scheduler', 'scheduler'], ['react', 'react'], ['react-dom', 'react-dom'],
  ['react-dom/client', 'react-dom-client'],
].map(([id, file]) => {
  const dir = dirname(require.resolve(id.split('/')[0] + '/package.json'));
  const src = readFileSync(join(dir, 'cjs', file + '.production.js'), 'utf8');
  return 'window.libs["' + id + '"] = {}; (function(exports,require){\n' + src +
    '\n})(window.libs["' + id + '"], id => window.libs[id]);';
}).join('\n');

async function mount(page, origin) {
  await page.goto(origin);
  await page.addScriptTag({ content: 'window.libs = {};\n' + modules });
  await page.evaluate(() => {
    window.__ModuleLoader__ = { load({ id, factory }) {
      const plugin = factory(key => window.libs[key]);
      let body;
      const scope = {
        effect: register => register(),
        sidebarRightTabs: { register(type) {
          if (type.id !== id) throw Error('unexpected guide id');
          const button = document.createElement('button');
          button.textContent = type.guide[0].title();
          button.onclick = () => window.showNote('one');
          document.body.prepend(button);
        } },
        slots: { inject: (_, install) => install(), register({ name, key }, component) {
          if (name !== 'sidebar.right.pane.tab' || key !== id) throw Error('wrong seat');
          body = component;
        } },
      };
      plugin.apply({ inject: (_, start) => start(scope) });
      const root = window.libs['react-dom/client'].createRoot(document.querySelector('main'));
      window.showNote = sessionId => root.render(sessionId ? window.libs.react.createElement(body, {
        sessionId, useTabInfo: () => ({ tab: { visible: true } }),
      }) : null);
    } };
  });
  await page.addScriptTag({ path: client });
  await page.getByRole('button', { name: '会話メモ' }).click();
  await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
}

test('empty conversation → edit, discard, write failure, reopen, new origin and concurrent update', async t => {
  isolatedHome(t);
  const first = await serve(t);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const input = page.getByRole('textbox');
  const button = text => page.getByRole('button', { name: text, exact: true });
  const value = async (text, view = page) => view.waitForFunction(
    expected => document.querySelector('textarea')?.value === expected && !document.querySelector('textarea').readOnly, text);
  await mount(page, first.origin);
  assert.equal(await input.inputValue(), '');
  await input.fill('cancel this');
  await button('キャンセル').click();
  await value('');
  const note = '日本語のメモ\n<em>plain text</em>';
  await input.fill(note);
  await page.route(first.url, route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await button('保存').click();
  await page.getByText(/保存できません/).waitFor();
  await page.evaluate(() => window.showNote(null));
  await input.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '会話メモ' }).click();
  await value(note);
  await page.getByText(/復元しました/).waitFor();
  // A reload loses every React object. This time recovery must come from
  // the same window's draft, not from the previous in-memory store.
  await mount(page, first.origin);
  await value(note);
  await page.getByText(/復元しました/).waitFor();
  await button('保存').click();
  await page.getByText(/保存済み/).waitFor();
  await page.evaluate(() => window.showNote('two'));
  await value('');
  await page.evaluate(() => window.showNote('one'));
  await value(note);
  const next = await serve(t);
  const other = await browser.newPage();
  await mount(other, next.origin);
  await value(note, other);
  await other.getByRole('textbox').fill('other window');
  await other.getByRole('button', { name: '保存', exact: true }).click();
  await other.getByText(/保存済み/).waitFor();
  await input.fill('my uncommitted version');
  await button('保存').click();
  await page.getByText(/別の画面で更新/).waitFor();
  assert.equal(await input.inputValue(), 'my uncommitted version');
  assert.equal(await page.locator('pre').textContent(), 'other window');
  await button('保存版を使う').click();
  await value('other window');
  await input.fill('my final version');
  await other.getByRole('textbox').fill('second update');
  await other.getByRole('button', { name: '保存', exact: true }).click();
  await other.getByText(/保存済み/).waitFor();
  await button('保存').click();
  await button('自分の入力で更新').click();
  await page.getByText(/保存済み/).waitFor();
  await mount(other, next.origin);
  await value('my final version', other);
});
