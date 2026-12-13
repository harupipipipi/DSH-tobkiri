import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { web } from './fixture.mjs';
import { hash, senderFixture } from './synthetic.mjs';

// The official Web launcher opens an empty Session of its own in addition
// to our three fixtures. It may append permission defaults and end-seed
// markers on open/restore; compare the actual message/turn records.
async function workSnapshot(host) {
  const { Context } = await host.load('cordis');
  const { JsonlSessionPersistence } = await host.load('dsh-session-persistence-jsonl');
  const ctx = new Context();
  const persistence = new JsonlSessionPersistence(ctx, { root: join(host.state, 'sessions') });
  try {
    const fingerprints = [];
    const snapshots = await persistence.list();
    assert.equal(snapshots.length, 4);
    for (const { header } of snapshots) {
      const h = await persistence.open(header.id, 'read');
      try {
        const events = (await h.read()).events;
        const count = kind => events.filter(event => event.type === kind).length;
        const turns = header.id.startsWith('fixture-103-') ? 2 : 0;
        for (const type of ['turn/start', 'user/message', 'assistant/message']) assert.equal(count(type), turns);
        assert.equal(count('agent/inbox/spliced'), 0);
        assert(!JSON.stringify(events).includes('tobkiri/peer-notice/v1'));
        const content = events.filter(event =>
          !['permission/preset', 'sandbox/mode', 'approval/policy', 'session/end-seed'].includes(event.type));
        fingerprints.push(hash(JSON.stringify([header.id, content])));
      } finally { await h.close(); }
    }
    return fingerprints.sort();
  } finally { await ctx.fiber.dispose(); }
}

function controls(page) {
  const name = '署名付きの受領票';
  const button = (parent, text) => parent.getByRole('button', { name: text, exact: true });
  const dialog = page.getByRole('dialog', { name });
  const click = text => button(dialog, text).click();
  const field = key => dialog.locator('[data-field="' + key + '"]').innerText();
  const wait = text => dialog.getByText(text).first().waitFor();
  const count = total => wait('受領済み ' + total + ' 件（直近5件）');
  const close = () => click('閉じる');
  const choose = raw => dialog.locator('input[type=file]').setInputFiles({
    name: 'IGNORED-filename.dshmsg', mimeType: 'application/octet-stream', buffer: Buffer.from(raw),
  });
  async function open() {
    const panel = button(page, '受領票を確認・登録');
    if (!await panel.isVisible()) await page.getByRole('button', { name: /セッションパネル/ }).first().click();
    await panel.click();
    await dialog.waitFor();
  }
  async function register(data) {
    await dialog.getByLabel('送り元 ID').fill(data.sender);
    await dialog.getByLabel('Ed25519 公開鍵').fill(data.key);
    await dialog.getByLabel('別経路の照合値').fill(data.pin);
    assert.equal(await button(dialog, '照合して登録').isDisabled(), true);
    await dialog.getByRole('checkbox').check();
    await click('照合して登録');
    await wait(/公開鍵と照合値が一致/);
  }
  return { open, dialog, field, wait, count, click, choose, register, close };
}

test('Official Web + synthetic sender: opt-in, pin, preview, explicit receipt, restart, replay, workspace and revoke', async t => {
  const sender = senderFixture(), host = await web(t);
  const a = await host.start();
  const before = await workSnapshot(host);
  const first = controls(a.page);
  assert.deepEqual(host.requests, []);
  await first.open();
  await first.wait(/未登録です/);
  await first.click('受取先 ID を作成');
  await first.count(0);
  const receiver = await first.field('receiver'), workspace = await first.field('workspace');
  const registration = sender.enroll(receiver, workspace);
  await first.register(registration);
  const calls = host.requests.length;
  await first.choose('IGNORED-content');
  await first.wait(/対応する形式/);
  const raw = sender.packet(receiver, workspace);
  await first.choose(raw.replace('review', 'followup'));
  assert.equal(host.requests.length, calls);
  await first.click('署名を検証');
  await first.wait(/受領・登録を拒否/);
  await first.count(0);
  await first.choose(raw);
  await first.click('署名を検証');
  await first.wait(/まだ受領していません/);
  await first.count(0);
  await first.click('この1件を受領');
  await first.count(1);
  const receipt = first.dialog.getByRole('listitem');
  assert((await receipt.innerText()).includes(hash(raw)));
  assert.deepEqual(await workSnapshot(host), before);
  await first.close();
  await a.open('beta');
  await first.open();
  await first.count(1);
  await first.close();
  await a.open('delta');
  await first.open();
  await first.wait(/未登録です/);
  assert.equal(await first.dialog.getByRole('listitem').count(), 0);
  await host.stop();

  const b = await host.start(), second = controls(b.page);
  await second.open();
  await second.count(1);
  assert.equal(await second.field('receiver'), receiver);
  assert.equal(await second.field('sender'), registration.sender);
  await second.choose(raw);
  await second.click('署名を検証');
  await second.wait(/すでに受領済み/);
  await second.count(1);
  await second.click('登録を取り消す');
  await second.click('この登録の取消を確定');
  await second.wait(/旧世代の依頼/);
  await second.count(1);
  await host.stop();

  const c = await host.start(), third = controls(c.page);
  await third.open();
  await third.count(1);
  assert.equal(await third.field('generation'), '2');
  assert.equal(await third.dialog.locator('input[type=file]').count(), 0);
  await third.wait(/受信は無効です/);
  await third.close();
  await host.stop();
  assert.deepEqual(await workSnapshot(host), before);
});
