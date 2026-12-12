// Offline Chromium. All requests terminate in this test, with a synthetic
// Cordis seat and owner. No DSH server, real profile or credential is used.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { host, profile } from './fixture.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const modules = [
  ['scheduler', 'scheduler'], ['react', 'react'], ['react-dom', 'react-dom'],
  ['react-dom/client', 'react-dom-client'],
].map(([id, file]) => {
  const dir = dirname(require.resolve(id.split('/')[0] + '/package.json'));
  const src = readFileSync(join(dir, 'cjs', file + '.production.js'), 'utf8');
  return 'window.libs["' + id + '"] = {}; (function(exports,require){\n' + src +
    '\n})(window.libs["' + id + '"], id => window.libs[id]);';
}).join('\n');

test('panel distinguishes unloaded, empty, errors and receipts; no implicit operations', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  page.setDefaultTimeout(4500);
  let writes = 0, requests = 0, failRead = false, dropReply = false;
  const api = host(profile(t), async (ns, ops, expected) => {
    writes++;
    if (writes === 2) throw { isDSHRemoteError: true, code: 'settings/conflict', details: { ns, actual: 9 } };
    return { ns, revision: expected + 1 };
  });
  await page.route('**/*', async route => {
    const req = route.request();
    if (req.url() === 'http://127.0.0.1:3000/') return route.fulfill({ contentType: 'text/html', body: '<main></main>' });
    if (req.url() !== 'http://127.0.0.1:3000/tobkiri/config-history') return route.abort();
    requests++;
    const input = req.postDataJSON();
    if (failRead && input.action === 'list') return route.fulfill({ status: 503, json: {} });
    const response = await api(input);
    if (dropReply && input.action !== 'list') return route.abort();
    return route.fulfill({ status: response.status, json: response.data });
  });
  await page.goto('http://127.0.0.1:3000/');
  await page.addScriptTag({ content: 'window.libs = {};\n' + modules });
  await page.evaluate(() => {
    const scope = {
      effect: register => register(),
      configForms: { get(name) {
        if (name !== 'ui-theme') throw Error('unexpected namespace');
        return { getSnapshot: () => ({ status: 'ready', writable: true, revision: 7,
          get value() { throw Error('settings values must not be read'); } }) };
      } },
      slots: { inject: (_, install) => install(), register({ name, inject }, Panel) {
        if (name !== 'settings.general.group.data.item') throw Error('not in settings');
        const root = window.libs['react-dom/client'].createRoot(document.querySelector('main'));
        root.render(window.libs.react.createElement(Panel, inject()));
      } },
    };
    window.__ModuleLoader__ = { load: ({ factory }) =>
      factory(key => window.libs[key]).apply({ inject: (_, start) => start(scope) }) };
  });
  await page.addScriptTag({ path: fileURLToPath(new URL('../lib/client.js', import.meta.url)) });
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await page.locator('summary').click();
  await page.getByText('未取得', { exact: true }).waitFor();
  assert.equal(requests, 0);
  await click('履歴を表示');
  await page.getByText('履歴はありません', { exact: true }).waitFor();
  const choose = () => page.getByRole('combobox').selectOption('reading');
  await choose();
  assert.equal(writes, 0);
  assert.equal(requests, 1);
  await click('選択した変更を適用して記録');
  const rows = page.getByRole('listitem');
  await rows.first().getByText('確定', { exact: true }).waitFor();
  assert.match(await rows.first().textContent(), /文字サイズ.*版 8/);
  await choose();
  await click('選択した変更を適用して記録');
  await rows.first().getByText('拒否（競合）', { exact: true }).waitFor();
  dropReply = true;
  await choose();
  await click('選択した変更を適用して記録');
  await page.getByText(/結果を確認できません/).waitFor();
  failRead = true;
  await click('履歴を更新');
  await page.getByText('履歴を取得できませんでした').waitFor();
  assert.equal(await rows.count(), 0);
  failRead = false;
  for (let i = 0; i < 55; i++) await api({ action: 'system', revision: i });
  await click('履歴を更新');
  await page.getByText('50件', { exact: true }).waitFor();
  assert.equal(await rows.count(), 10);
  for (let i = 0; i < 4; i++) await click('さらに表示');
  assert.equal(await rows.count(), 50);
  assert.equal(writes, 58);
});
