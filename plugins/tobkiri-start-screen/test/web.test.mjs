import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { web } from './fixture.mjs';

const task = '自動化タスク', plugins = 'プラグイン', normal = '通常起動（会話）';
const read = file => readFileSync(file, 'utf8');
const taskFor = version => JSON.stringify({
  extension: '@deepseek-ai/dsh-client-ui-schedule', version, id: 'schedules',
}) + '\n';

test('real Web: two profiles, two panels, new ports, normal settings and explicit reset', async t => {
  const { create, boot, version } = await web(t);
  const storedTask = taskFor(version);
  const a = create('example-a'), b = create('example-b');
  const previous = [];
  for (const [profile, target] of [[a, plugins], [b, task]]) {
    const ui = await boot(profile);
    await ui.expectPanel('conversation');
    assert.deepEqual(ui.actions, ['read']);
    assert.equal(existsSync(profile.file), false);
    previous.push(ui.port);
    await ui.open();
    assert(await ui.radio(normal).isChecked());
    await ui.radio(target).check();
    await ui.button('閉じる').click();
    assert.equal(existsSync(profile.file), false);
    await ui.open();
    await ui.choose(target);
    await ui.expectPanel('conversation');
    assert.deepEqual(ui.actions, ['read', 'read', 'read', 'save']);
    assert.equal(read(profile.patch), profile.initial);
  }
  assert.equal(read(b.file), storedTask);
  const second = await boot(b);
  assert.notEqual(second.port, previous[1]);
  await second.expectPanel('schedule');
  await second.open();
  assert(await second.radio(task).isChecked());
  await second.button('会話に戻る').click();
  await second.expectPanel('conversation');
  await second.button('アカウントメニュー').click();
  await second.page.getByText('設定', { exact: true }).last().click();
  await second.page.getByText('一般', { exact: true }).first().waitFor();

  const first = await boot(a);
  assert.notEqual(first.port, previous[0]);
  await first.expectPanel('plugin-manager');
  await first.open();
  assert(await first.radio(plugins).isChecked());
  await first.choose(normal);
  await first.expectPanel('plugin-manager');
  assert(!existsSync(a.file));
  const cleared = await boot(a);
  await cleared.expectPanel('conversation');
  assert.deepEqual(cleared.actions, ['read']);
  assert.equal(read(a.patch), a.initial);
  assert.equal(read(b.patch), b.initial);
  assert.equal(read(b.file), storedTask);
});

test('real Web: unknown, disabled and shadowed destinations require a fresh choice', async t => {
  const { create, boot, version } = await web(t);
  const storedTask = taskFor(version);
  const a = create('invalid');
  const invalid = JSON.stringify({ extension: 'example.invalid', id: 'https://invalid.invalid/hidden', version: '1' });
  writeFileSync(a.file, invalid);
  const bad = await boot(a);
  await bad.expectPanel('conversation');
  await bad.open();
  await bad.dialog.getByText(/画面 ID、拡張、版/).waitFor();
  assert(!(await bad.dialog.innerText()).includes('invalid.invalid'));
  assert.equal(read(a.file), invalid);
  await bad.choose(task);
  assert.equal(read(a.file), storedTask);

  for (const duplicate of [false, true]) {
    const x = create(duplicate ? 'shadow' : 'disabled', { duplicate });
    writeFileSync(x.file, storedTask);
    if (!duplicate) {
      writeFileSync(x.patch, JSON.stringify([...JSON.parse(x.initial), { id: 'ui-schedule', disabled: true }]));
    }
    const ui = await boot(x);
    await ui.expectPanel('conversation');
    await ui.open();
    await ui.dialog.getByText(duplicate ? /登録の重複、または/ : /指定した拡張は未導入/).waitFor();
    assert(await ui.radio(task).isDisabled());
    assert(await ui.radio(plugins).isEnabled());
    assert.equal(await ui.page.getByText('UNEXPECTED SHADOW').count(), 0);
    assert.equal(read(x.file), storedTask);
    await ui.choose(plugins);
    assert.equal(JSON.parse(read(x.file)).id, 'plugins');
  }
});

test('real Web: a delayed initial response never overrides the user', async t => {
  const { create, boot, version } = await web(t);
  const storedTask = taskFor(version);
  const x = create('late');
  writeFileSync(x.file, storedTask);
  const { promise, resolve } = Promise.withResolvers();
  const ui = await boot(x, promise);
  assert.deepEqual(ui.actions, ['read']);
  try { await ui.button(plugins).click(); } finally { resolve(); }
  await ui.expectPanel('plugin-manager');
  await wait(200);
  await ui.expectPanel('plugin-manager');
  assert.equal(read(x.file), storedTask);
});

test('real Web: another verified version remains unmodified until explicit reselection', async t => {
  const { create, boot, version } = await web(t);
  const x = create('version-reselection');
  const old = taskFor(version === '0.3.0-rc.1' ? '0.3.0-rc.3' : '0.3.0-rc.1');
  writeFileSync(x.file, old);
  const ui = await boot(x);
  await ui.expectPanel('conversation');
  assert.equal(read(x.file), old);
  assert.deepEqual(ui.actions, ['read']);
  await ui.open();
  await ui.dialog.getByRole('status').getByText(/対象外の版/).waitFor();
  assert(await ui.radio(task).isEnabled());
  await ui.choose(task);
  await ui.expectPanel('conversation');
  assert.equal(read(x.file), taskFor(version));
  assert.equal(read(x.patch), x.initial);
  const later = await boot(x);
  await later.expectPanel('schedule');
  assert.deepEqual(later.actions, ['read']);
});
