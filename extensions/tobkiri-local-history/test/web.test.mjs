import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { web } from './fixture.mjs';
import { sample } from './sample.mjs';

async function stored(host, fn) {
  const { Context } = await host.load('cordis');
  const { JsonlSessionPersistence } = await host.load('dsh-session-persistence-jsonl');
  const context = new Context();
  const persistence = new JsonlSessionPersistence(context, { root: join(host.state, 'sessions') });
  try { return await fn(context, persistence); }
  finally { await context.fiber.dispose(); }
}
async function read(host, id) {
  return stored(host, async (_, persistence) => {
    const handle = await persistence.open(id, 'read');
    try { return { header: handle.header, events: (await handle.read()).events }; }
    finally { await handle.close(); }
  });
}

// Only the synthetic profile exists here. With the CLI stopped, exercise the
// official restore, append and flush paths, not a raw file append or a model.
async function appendTurn(host, id) {
  return stored(host, async ctx => {
    const { PersistedSessionDataService } = await host.load('dsh-session-data-persisted');
    const { Session } = await host.load('dsh-session-store');
    const service = new PersistedSessionDataService(ctx);
    const data = await service.open(id, { mode: 'write' });
    try {
      const session = Session.fromData(data, { mode: 'restore' });
      assert.equal(session.deriveMessages().length, 202);
      assert.equal(session.deriveMessages()[0].role, 'user');
      session.append('turn/start', { turn: 102 });
      session.append('user/message', { id: randomUUID(), role: 'user', source: { kind: 'user' },
        content: [{ type: 'text', text: 'Local follow-up' }] }, { surfaceOp: 'append' });
      session.append('turn/end', { turn: 102, reason: { kind: 'completed' } });
      await data.flush();
      assert.equal(session.deriveMessages().at(-1).content[0].text, 'Local follow-up');
    } finally { await data.close(); }
  });
}

const selected = async page => (await page.locator('[data-row-key^="session:"][aria-selected="true"]')
  .first().getAttribute('data-row-key')).slice('session:'.length);
const permissions = events => events.filter(e =>
  ['approval/policy', 'permission/preset', 'sandbox/mode'].includes(e.type)).map(e => [e.type, e.data]);
const migrate = dialog => dialog.getByRole('button', { name: '選択した枝を移行' });
async function preview(surface, path) {
  const { dialog, launch } = surface;
  await launch();
  await dialog.locator('input[type=file]').setInputFiles(path);
  const choices = dialog.getByRole('combobox');
  await choices.selectOption('0');
  await dialog.getByText(/選択中の枝 202 件（末尾は元の位置 2）。対象外の枝・後続 1 件/).waitFor();
  assert.match(await dialog.innerText(), /静止 PNG 1 件、欠損 1 件/);
  assert.equal(await migrate(dialog).isDisabled(), true);
  await dialog.locator('summary').click();
  const image = dialog.getByRole('img', { name: '発言 1 の静止 PNG 1' });
  await image.waitFor();
  assert.deepEqual(await image.evaluate(i => [i.naturalWidth, i.naturalHeight]), [8, 8]);
  await dialog.locator('summary').click();
  assert.doesNotMatch(await dialog.innerHTML(), /IGNORED-|old-fixture|source-msg-|source-chat/);
  await dialog.getByRole('checkbox').check();
  return choices;
}

test('Web: 202 selected messages, PNG, missing image, cancel, consent, restore, follow-up and duplicate refusal', async t => {
  const host = await web(t);
  const original = JSON.stringify(sample());
  const path = join(host.home, 'conversations.json');
  await writeFile(path, original, { flag: 'wx', mode: 0o400 });
  const first = await host.start(true);
  const blankId = await selected(first.page);
  const { dialog } = first;
  const choices = await preview(first, path);
  assert.ok(await choices.locator('option[value="1"]').evaluate(option => option.disabled));
  await choices.selectOption('2');
  await dialog.getByRole('alert').waitFor();
  assert.match(await dialog.getByRole('alert').innerText(), /他の会話を選択できます/);
  assert.equal(await dialog.getByRole('checkbox').count(), 0);
  await choices.selectOption('0');
  await dialog.getByRole('checkbox').waitFor();
  assert.ok(await migrate(dialog).isDisabled());
  await dialog.getByRole('button', { name: 'キャンセル' }).click();
  assert.equal(host.requests.length, 0);
  await preview(first, path);
  await migrate(dialog).click();
  await dialog.getByText(/^新しい会話に保存しました/).waitFor();
  const id = (await dialog.getByRole('status').innerText()).match(/ID: ([0-9a-f-]{36})/)[1];
  assert.notEqual(id, blankId);
  assert.equal(host.requests.length, 1);
  await host.stop();

  const blank = await read(host, blankId);
  const copy = await read(host, id);
  assert.equal(copy.header.cwd, host.work);
  assert.equal(copy.header.id, id);
  assert.deepEqual(permissions(copy.events), permissions(blank.events));
  assert.deepEqual(copy.events.find(e => e.type === 'system/message').data.message.content, []);
  assert.equal(copy.events.find(e => e.type === 'sandbox/mode').data.mode, 'workspace-write');
  assert.equal(copy.events.find(e => e.type === 'approval/policy').data.policy, 'ask');
  assert.ok(!copy.events.some(e => e.type.startsWith('tool/')));
  assert.doesNotMatch(JSON.stringify(copy), /IGNORED-|source-chat|source-msg-|old-fixture|off-path/);
  const messages = copy.events.filter(e => ['user/message', 'assistant/message'].includes(e.type))
    .map(e => e.data.message ?? e.data);
  assert.equal(messages.length, 202);
  assert.equal(new Set(messages.map(m => m.id)).size, 202);
  for (const [i, m] of messages.entries()) {
    assert.equal(m.role, i % 2 ? 'assistant' : 'user');
    assert.ok(m.content[0].text.includes('\nBranch line ' + i + '\n'));
  }
  assert.match(messages[0].content[0].text, /添付欠損 1 件/);
  assert.match(messages.at(-1).content[0].text, /元の位置 2 /);
  const { readImageFile } = await host.load('dsh-attachment-local');
  const image = await readImageFile(join(host.state, 'attachments', 'v1'), messages[0].content[1].attachment);
  assert.deepEqual([image.ref.width, image.ref.height], [8, 8]);
  assert.ok(image.data.length > 0);
  await appendTurn(host, id);
  const updated = await read(host, id);
  assert.equal(updated.events.filter(e => e.type === 'turn/end').length, 102);
  assert.deepEqual(updated.events.slice(0, copy.events.length), copy.events);

  const second = await host.start();
  await preview(second, path);
  await migrate(second.dialog).click();
  await second.dialog.getByText(/^同じ移行 ID がすでにあります/).waitFor();
  assert.match(await second.dialog.getByRole('status').innerText(), /出所・完了状態は不明.*添付画像が残っている場合/);
  assert.equal(host.requests.length, 2);
  await second.dialog.getByRole('button', { name: '閉じる' }).click();
  // No log writes by retry. Opening in the standard UI below will add its normal resume marker.
  assert.deepEqual(await read(host, id), updated);
  const project = second.page.locator('[data-row-key^="workspace:"]').filter({ hasText: 'working' }).first();
  const editor = second.page.locator('[data-composer-input="true"]:visible').first();
  await editor.waitFor();
  if (await project.getAttribute('aria-expanded') === 'false') await project.click();
  await second.page.locator('[data-row-key="session:' + id + '"]').click();
  await second.page.getByText('Local follow-up', { exact: true }).first().waitFor();
  await second.page.getByText(/Branch line 201/).first().waitFor();
  await editor.click({ position: { x: 16, y: 6 } });
  await second.page.keyboard.insertText('Next local draft');
  assert.ok((await editor.innerText()).includes('Next local draft'));
  await host.stop();
  const resumed = await read(host, id);
  assert.deepEqual(resumed.header, updated.header);
  assert.deepEqual(resumed.events.slice(0, updated.events.length), updated.events);
  assert.deepEqual(resumed.events.slice(updated.events.length).map(e => e.type), ['session/end-seed']);
  const after = await read(host, blankId);
  assert.deepEqual(after.header, blank.header);
  assert.deepEqual(after.events.slice(0, blank.events.length), blank.events);
  assert.ok(after.events.slice(blank.events.length).every(e => e.type === 'session/end-seed'));
  assert.equal(await readFile(path, 'utf8'), original);
});

test('Web: read-only default against workspace-write Host blocks before choosing any file', async t => {
  const host = await web(t, true);
  const { page, dialog, launch } = await host.start(true);
  const blankId = await selected(page);
  await launch();
  assert.match(await dialog.getByRole('alert').innerText(), /通常の権限が一致することを確認できない/);
  assert.equal(await dialog.locator('input[type=file]').count(), 0);
  assert.equal(host.requests.length, 0);
  await host.stop();
  const blank = await read(host, blankId);
  assert.equal(blank.events.find(e => e.type === 'sandbox/mode').data.mode, 'read-only');
});

test('Web: a committed import with a lost response warns about residues and never auto-retries', async t => {
  const host = await web(t);
  const path = join(host.home, 'conversations.json');
  await writeFile(path, JSON.stringify(sample()), { flag: 'wx', mode: 0o400 });
  const surface = await host.start(true);
  const { dialog } = surface;
  await preview(surface, path);
  host.loseOneReply();
  await migrate(dialog).click();
  await dialog.getByText(/^保存結果は未確認/).waitFor();
  assert.equal(host.lostAfterSuccess(), true);
  assert.match(await dialog.getByRole('status').innerText(), /会話の一部や画像が残った可能性/);
  assert.equal(host.requests.length, 1);
  await dialog.getByRole('button', { name: '閉じる' }).click();
  await preview(surface, path);
  await migrate(dialog).click();
  await dialog.getByText(/^同じ移行 ID がすでにあります/).waitFor();
  assert.equal(host.requests.length, 2);
});
