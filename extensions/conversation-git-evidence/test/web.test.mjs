import assert from 'node:assert/strict';
import { test } from 'node:test';
import { web } from './fixture.mjs';

const shaA = '1234567890abcdef1234567890abcdef12345678';
const shaB = 'abcdef1234567890abcdef1234567890abcdef12';
const first = 'https://github.com/fixture-one/alpha/commit/' + shaA;
const other = 'https://github.com/fixture-two/beta/commit/' + shaB;
const patch = sha => ({ name: 'IGNORED-file.patch', mimeType: 'text/plain', buffer:
  Buffer.from('From ' + sha + ' Mon Sep 17 00:00:00 2001\nSubject: IGNORED-BODY\n\nIGNORED-TERMINAL') });

function controls(page) {
  const button = (parent, name) => parent.getByRole('button', { name, exact: true });
  const ref = n => button(page, 'ターン ' + n + ' に Git を関連付ける');
  const dialog = page.getByRole('dialog', { name: 'Git の手動リンク' });
  const close = () => button(dialog, '閉じる').click();
  const rows = dialog.getByRole('listitem');
  const entry = dialog.getByRole('textbox');
  const mode = dialog.getByRole('combobox');
  const check = dialog.getByRole('checkbox');
  const save = button(dialog, '手動リンクを保存');
  async function open(n) {
    if (n) await ref(n).click();
    else {
      const panel = button(page, 'この会話の Git リンク');
      if (!await panel.isVisible()) await page.getByRole('button', { name: /セッションパネル/ }).first().click();
      await panel.click();
    }
    await dialog.getByText(/^この会話のリンク ·/).waitFor();
  }
  async function add(count) {
    assert.equal(await save.isDisabled(), true);
    await check.check();
    await save.click();
    await dialog.getByText('この会話のリンク · ' + count + ' 件', { exact: true }).waitFor();
    assert.equal(await rows.count(), count);
    assert.match(await dialog.innerText(), /手動リンクを更新しました/);
  }
  return { open, ref, close, rows, dialog, entry, mode, check, save, add };
}

test('Official Web: two repositories and two turns, patch mismatch, manual failure, receipt unknown, restart and reverse links', async t => {
  const host = await web(t);
  const client = await host.start();
  const ui = controls(client.page);
  assert.deepEqual(host.requests, []);
  await ui.open(1);
  await ui.entry.fill(first + '?forbidden=IGNORED-QUERY');
  await ui.dialog.getByRole('alert').waitFor();
  assert.equal(await ui.save.count(), 0);
  await ui.entry.fill(first);
  const file = ui.dialog.locator('input[type=file]');
  await file.setInputFiles(patch(shaB));
  await ui.dialog.getByText(/先頭の SHA が一致しない/).waitFor();
  assert.equal(await ui.save.count(), 0);
  assert.deepEqual(host.requests, ['inspect']);
  await file.setInputFiles(patch(shaA));
  await ui.dialog.getByText(/先頭の SHA が一致。/).waitFor();
  await ui.add(1);
  await ui.mode.selectOption('push/unknown');
  await ui.entry.fill(first);
  await ui.add(2);
  await ui.close();
  await ui.open(2);
  await ui.entry.fill(other);
  await ui.add(3);
  await ui.mode.selectOption('push/failed');
  await ui.entry.fill(other);
  await ui.add(4);
  await ui.mode.selectOption('commit/failed');
  await ui.entry.fill('fixture-two/beta');
  await ui.add(5);
  await ui.close();
  assert.equal(host.requests.filter(x => x === 'link').length, 5);
  await client.open('beta');
  await ui.open(1);
  assert.equal(await ui.rows.count(), 0);
  await ui.close();
  await client.open('delta');
  await ui.open(1);
  assert.equal(await ui.rows.count(), 0);
  await host.stop();

  const second = await host.start();
  const next = controls(second.page);
  await next.open();
  assert.equal(await next.rows.count(), 5);
  const contents = await next.rows.allInnerTexts();
  assert.match(contents[0], /fixture-one\/alpha.*commit · 固定参照/);
  assert.ok(contents[0].includes(shaA) && contents[0].includes('ターン 1 へ') && contents[0].includes('パッチ先頭'));
  assert.ok(contents[1].includes(shaA) && contents[1].includes('push · 不明（受領証なし）'));
  assert.match(contents[2], /fixture-two\/beta.*commit · 固定参照/);
  assert.ok(contents[2].includes(shaB) && contents[2].includes('ターン 2 へ'));
  assert.ok(contents[3].includes(shaB) && contents[3].includes('push · 失敗（本人申告）'));
  assert.ok(contents[4].includes('commit · 失敗（本人申告）') && contents[4].includes('SHA なし'));
  assert.doesNotMatch(contents.join(' '), /IGNORED-|成功|http|Synthetic/);
  assert.equal(await next.dialog.getByRole('link').count(), 0);
  await next.rows.first().getByRole('button', { name: 'ターン 1 へ' }).click();
  await next.dialog.waitFor({ state: 'detached' });
  await next.ref(1).evaluate(b => new Promise(resolve => requestAnimationFrame(() => resolve(b === document.activeElement))))
    .then(active => assert.ok(active));
  await next.open(1);
  const last = next.rows.last();
  await last.getByRole('button', { name: '解除', exact: true }).click();
  assert.equal(await next.rows.count(), 5);
  await last.getByRole('button', { name: 'このリンクだけ解除' }).click();
  await next.dialog.getByText('この会話のリンク · 4 件', { exact: true }).waitFor();
  await next.close();
  await next.open(2);
  assert.equal(await next.rows.count(), 4);
});
