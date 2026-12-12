import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { marker, web } from './fixture.mjs';

const text = path => readFileSync(path, 'utf8');
const ipv4 = 'http://127.0.0.1:46533/mcp';
const ipv6 = 'http://[::1]:46534/mcp';
const source = JSON.stringify({ mcpServers: {
  [marker]: { type: 'http', url: ipv4 }, next: { type: 'streamable-http', url: ipv6 },
  unselected: { type: 'http', url: 'http://127.0.0.1:46535/mcp' },
  env: { type: 'http', url: ipv4, env: { HIDDEN: marker } },
  shell: { command: 'not-a-real-command-issue86', args: [marker] },
  query: { type: 'http', url: ipv4 + '?value=' + marker },
  unknown: { type: 'http', url: ipv6, other: marker },
  duplicate: { type: 'http', url: ipv6 },
  headers: { type: 'http', url: ipv4, headers: { Authorization: marker } },
} });

async function setup(t, shared) {
  const host = await web(t, shared);
  const { work, page } = host;
  const file = join(work, marker + '.json');
  writeFileSync(file, source);
  const dialog = page.getByRole('dialog', { name: 'ローカル MCP の取込' });
  const fileInput = dialog.locator('input[type=file]');
  const store = dialog.getByRole('button', { name: '無効のまま保存' });
  const check = i => dialog.getByRole('checkbox').nth(i);
  async function preview() {
    await page.getByRole('button', { name: 'ローカル取込' }).click();
    await fileInput.setInputFiles(file);
    await dialog.getByText(ipv4, { exact: true }).waitFor();
    assert.equal(await fileInput.inputValue(), '');
    assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert(!(await dialog.innerHTML()).includes(marker));
    assert.equal(await dialog.locator('li').count(), 9);
    assert.equal(await dialog.getByText(/^除外：/).count(), 6);
    assert(await store.isDisabled());
    assert(await check(3).isDisabled());
  }
  return { ...host, preview, dialog, check, store, file };
}

test('Web: review, opt-in, cancel, explicit save, disabled profile rows and standard command confirmation', async t => {
  const { preview, page, check, dialog, store, saves, file, patch, parse } = await setup(t, false);
  const before = text(patch);
  await preview();
  await check(0).check();
  await check(3).check();
  assert(await store.isEnabled());
  await check(1).check();
  assert(!await check(3).isChecked());
  assert(await store.isDisabled());
  await check(3).check();
  await dialog.locator('input[type=file]').setInputFiles({
    name: marker + '.json', mimeType: 'application/json', buffer: Buffer.from('{"mcpServers":{"' + marker),
  });
  await dialog.getByRole('alert').waitFor();
  assert(await store.isDisabled());
  assert(!(await dialog.innerHTML()).includes(marker));
  assert.equal(await dialog.getByRole('checkbox').count(), 0);
  await dialog.locator('input[type=file]').setInputFiles(file);
  await check(0).check();
  await check(3).check();
  await dialog.getByRole('button', { name: 'キャンセル' }).click();
  assert.equal(text(patch), before);
  assert.equal(text(file), source);
  assert.equal(saves.length, 0);

  await preview();
  await check(0).check();
  await check(1).check();
  await check(3).check();
  assert.equal(saves.length, 0);
  await store.click();
  await dialog.getByText(/^無効のまま保存しました/).waitFor();
  assert.deepEqual(saves, [{ approval: 'add-disabled-loopback-v1', targets: [
    { family: 4, port: 46533 }, { family: 6, port: 46534 },
  ] }]);
  const names = await dialog.locator('code').allTextContents();
  assert.equal(names.length, 2);
  assert(!(await dialog.innerHTML()).includes(marker));
  const after = text(patch);
  assert(!after.includes(marker));
  const expected = parse(before);
  for (const [i, name] of names.entries()) {
    assert.match(name, /^mcp_[0-9a-f]{28}$/);
    expected[0].config.servers[name] = { transport: 'streamable-http', url: [ipv4, ipv6][i], enabled: false };
  }
  assert.deepEqual(parse(after), expected);
  assert.equal(text(file), source);
  await dialog.getByRole('button', { name: '閉じる' }).click();
  const toggle = page.getByRole('switch', { name: 'fixture-command を有効にする' });
  await toggle.click();
  await page.getByText('ローカルコマンドを実行しますか？', { exact: true }).waitFor();
  assert(await page.getByRole('button', { name: '有効にして実行' }).isDisabled());
  await page.getByRole('button', { name: 'キャンセル' }).click();
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  assert.equal(text(patch), after);
});

test('Web: even an empty shared home patch refuses the import without writes', async t => {
  const { preview, check, store, dialog, patch, common, file } = await setup(t, true);
  const before = text(patch);
  await preview();
  await check(1).check();
  await check(3).check();
  await store.click();
  await dialog.getByText(/^この構成では保存できません/).waitFor();
  assert.equal(text(common), '[]');
  assert.equal(text(patch), before);
  assert.equal(text(file), source);
});
