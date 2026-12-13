// Real Chromium, React and pinned DSH core pieces. Cordis, navigation, the
// editor, Host and access baseline are synthetic. No actual messages or RPCs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test, after } from 'node:test';
import { runtime } from './upstream.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
after(() => browser.close());
const plugin = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
const draft = '下書き <b> & 日本語\n二行目';
const key = 'tobkiri-draft-recovery.v1.A';

function harness(owner) {
  function observable(value) {
    const listeners = new Set();
    return {
      getSnapshot: () => value,
      set(next) { value = next; for (const f of [...listeners]) f(); },
      subscribe(f) { listeners.add(f); return () => listeners.delete(f); },
    };
  }
  function session(sessionId) {
    const core = new SubmitMachine();
    const state = observable({ phase: 'plain', draft: '', draftRev: 0, attachmentIds: [] });
    const update = patch => state.set({ ...state.getSnapshot(), ...core.state, ...patch });
    const editor = Object.assign(new Policy(), {
      state, core, canInsertReferences: () => true,
      setDraft: text => update({ draft: text, draftRev: state.getSnapshot().draftRev + 1 }),
      start() {
        const [fx] = core.dispatch({ type: 'enter', ...state.getSnapshot(), occurrences: [], quotes: [], mode: 'queue' });
        this.attempt = fx.attempt;
        update({});
      },
      settle(ok) {
        const effects = core.dispatch({ type: 'sink-settled', attempt: this.attempt, ok });
        if (effects.some(e => e.type === 'commit-draft')) this.setDraft('');
        else update({});
      },
    });
    Object.defineProperties(editor, {
      snapshot: { get: state.getSnapshot }, attachmentIds: { get: () => state.getSnapshot().attachmentIds },
    });
    return { ctx: { editor }, sessionId, session: observable({ removed: false }) };
  }
  window.a = session('A');
  window.b = session('B');
  window.draftInitializations = 0;
  const current = observable();
  window.select = target => current.set({ key: target.sessionId, ctx: target.ctx });
  select(a);
  const slots = new SlotCore();
  const scope = {
    slots, uiSession: { adapter: { current } }, sessions: {
      binding: id => id === 'A' ? a : b,
      retainInfo: id => observable({ retainedBy: { mainView: +(current.getSnapshot().key === id) } }),
    },
    conversation: { input: {
      for: ctx => ctx.editor,
      requestDraftInitialization(binding, options) {
        window.draftInitializations++;
        if (options.whenDraftExists !== 'keep' || current.getSnapshot().ctx !== binding.ctx) throw Error('wrong binding');
        return binding.ctx.editor.requestDraftInitialization(options);
      },
    } },
    effect: fn => { window.dispose = fn(); },
  };
  window.__DSH_REMOTE_ACCESS__ = { type: 'baseline', owner };
  window.__ModuleLoader__ = { load: ({ factory }) => factory().apply({ inject: (_, start) => start(scope) }) };
  const root = libs['react-dom/client'].createRoot(document.getElementById('root'), new RootErrorCapture().options);
  const Broken = () => { throw Error('raw-exception-PRIVATE'); };
  slots.register({ name: 'root' }, Broken);
  window.crash = uncaught => root.render(uncaught ? React.createElement(Broken) : React.createElement(
    SlotErrorBoundary, { slotKey: 'root', onEntryError: err =>
      slots.reportEntryError('root', slots.entries('root')[0], err, { abdicate: true }) },
    React.createElement(Broken)));
  window.report = () => slots.reportFactoryError('conversation.content', {}, Error('SECRET'));
}

async function run(t, owner = true) {
  const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 760 } });
  t.after(() => page.close());
  page.setDefaultTimeout(4000);
  const url = 'http://127.0.0.1:3000/';
  const unexpected = [];
  await page.route('**/*', route => {
    if (route.request().url() !== url) { unexpected.push(route.request().url()); return route.abort(); }
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><div id="root"></div><script>' +
      runtime + '\n(' + harness.toString() + ')(' + owner + ');\n' + plugin + '</script>' });
  });
  t.after(() => assert.deepEqual(unexpected, []));
  await page.goto(url);
  const button = name => page.getByRole('button', { name, exact: true });
  const click = name => button(name).click();
  const dialog = page.getByRole('dialog');
  const reload = async name => {
    await page.getByRole('checkbox').check();
    await Promise.all([page.waitForEvent('load'), click(name)]);
  };
  return { page, dialog, button, click, reload };
}

test('slot crash, explicit rescue, real reload, repeated failure and narrow reset', async t => {
  const { page, dialog, click, reload, button } = await run(t);
  await page.evaluate(text => {
    localStorage.setItem('dsh.layout.widths', '{"sidebar":300}');
    localStorage.setItem('dsh.conversation.A', 'preserve original draft record');
    localStorage.setItem('unrelated', 'untouched');
    a.ctx.editor.setDraft(text);
    crash(false);
  }, draft);
  await dialog.waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
  await click('診断コードを表示');
  assert.match(await dialog.innerText(), /DSH-WEB-RENDER/);
  assert.doesNotMatch(await dialog.innerHTML(), /下書き|PRIVATE|SECRET|untouched/);
  assert.ok(await button('再読み込みして再試行').isDisabled());
  await page.evaluate(() => { report(); report(); });
  assert.equal(await dialog.count(), 1);
  await click('このタブに本文を退避');
  assert.equal(await page.evaluate(k => JSON.parse(sessionStorage.getItem(k)).text, key), draft);
  await reload('再読み込みして再試行');
  assert.equal(await page.evaluate(() => localStorage.getItem('dsh.layout.widths')), '{"sidebar":300}');
  assert.equal(await page.evaluate(() => a.ctx.editor.snapshot.draft), '');
  await page.evaluate(() => crash(false));
  await dialog.waitFor();
  await reload('左右のパネル幅だけ初期化して再試行');
  assert.deepEqual(await page.evaluate(() => ({ ...localStorage })),
    { 'dsh.conversation.A': 'preserve original draft record', unrelated: 'untouched' });
  await click('草稿の復旧');
  // A blank local editor does not establish that the shared store is empty.
  const newer = JSON.stringify({ draft: { text: '架空メモB', references: [] }, view: null, viewRequest: null });
  await page.evaluate(value => localStorage.setItem('dsh.conversation.A', value), newer);
  await click('退避した本文を表示');
  assert.equal(await page.getByRole('textbox').inputValue(), draft);
  assert.ok(await page.getByRole('textbox').evaluate(node =>
    node.readOnly && node.selectionStart === 0 && node.selectionEnd === node.value.length));
  assert.equal(await button('空の入力欄に戻す').count(), 0);
  assert.equal(await page.evaluate(() => a.ctx.editor.snapshot.draft), '');
  assert.equal(await page.evaluate(() => a.ctx.editor.core.state.phase), 'plain');
  await click('退避だけを削除');
  await click('削除を確定');
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
  assert.equal(await page.evaluate(() => a.ctx.editor.snapshot.draft), '');
  assert.equal(await page.evaluate(() => window.draftInitializations), 0);
  assert.equal(await page.evaluate(() => localStorage.getItem('dsh.conversation.A')), newer);
});

test('slow refusal, newer edits, stale settlement and success use current state only', async t => {
  const { page, dialog, click, button } = await run(t);
  await page.evaluate(() => { a.ctx.editor.setDraft('A1'); a.ctx.editor.start(); report(); });
  assert.match(await dialog.innerText(), /送信処理中/);
  assert.ok(await page.getByRole('checkbox').isDisabled());
  await page.evaluate(() => a.ctx.editor.settle(false));
  await click('このタブに本文を退避');
  await page.evaluate(() => { a.ctx.editor.setDraft('A2'); a.ctx.editor.settle(false); });
  assert.equal(await button('空の入力欄に戻す').count(), 0);
  assert.equal(await page.evaluate(() => a.ctx.editor.snapshot.draft), 'A2');
  assert.match(await dialog.innerText(), /今の入力は退避内容と異なります/);
  await click('入力中の本文を表示して手動でコピー');
  assert.equal(await page.getByRole('textbox').inputValue(), 'A2');
  await page.evaluate(() => { a.ctx.editor.start(); a.ctx.editor.settle(true); });
  assert.equal(await page.getByRole('textbox').count(), 0);
  assert.equal(await page.evaluate(() => a.ctx.editor.snapshot.draft), '');
  assert.equal(await page.evaluate(k => JSON.parse(sessionStorage.getItem(k)).text, key), 'A1');
});

test('active Session only, including late failure and a removed binding', async t => {
  const { page, click, dialog } = await run(t);
  await page.evaluate(() => { a.ctx.editor.setDraft('A'); report(); });
  await click('このタブに本文を退避');
  await click('退避した本文を表示');
  await page.evaluate(() => {
    a.ctx.editor.start(); select(b); b.ctx.editor.setDraft('B'); a.ctx.editor.settle(false);
  });
  assert.equal(await dialog.count(), 0);
  assert.equal(await page.getByRole('button').count(), 0);
  await page.evaluate(() => report());
  assert.equal(await page.getByText('退避した本文を表示').count(), 0);
  await click('入力中の本文を表示して手動でコピー');
  assert.equal(await page.getByRole('textbox').inputValue(), 'B');
  await page.evaluate(() => { select(a); a.ctx.editor.setDraft(''); });
  await click('草稿の復旧');
  await click('退避した本文を表示');
  assert.equal(await page.getByRole('textbox').inputValue(), 'A');
  assert.deepEqual(await page.evaluate(() => [a.ctx.editor.snapshot.draft, b.ctx.editor.snapshot.draft]), ['', 'B']);
  await page.evaluate(() => a.session.set({ removed: true }));
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(await page.getByRole('button').count(), 0);
});

test('uncaught root error, attachment warning, storage refusal and cleanup', async t => {
  const { page, dialog, click } = await run(t);
  await page.evaluate(() => {
    Storage.prototype.setItem = Storage.prototype.removeItem = () => { throw Error('PRIVATE'); };
    a.ctx.editor.setDraft('manual copy');
    a.ctx.editor.state.set({ ...a.ctx.editor.snapshot, attachmentIds: ['PRIVATE_ID'] });
    crash(true);
  });
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /添付ファイルは退避できません/);
  await click('このタブに本文を退避');
  assert.match(await dialog.innerText(), /退避できません。本文を表示/);
  await click('入力中の本文を表示して手動でコピー');
  assert.equal(await page.getByRole('textbox').inputValue(), 'manual copy');
  await page.getByRole('checkbox').check();
  await click('左右のパネル幅だけ初期化して再試行');
  assert.match(await dialog.innerText(), /初期化できません/);
  assert.doesNotMatch(await dialog.innerHTML(), /PRIVATE/);
  assert.deepEqual(await page.evaluate(() => a.ctx.editor.snapshot.attachmentIds), ['PRIVATE_ID']);
  await page.evaluate(() => { dispose(); report(); });
  assert.equal(await page.getByRole('button').count(), 0);
});

test('non-owner page never gets an escape hatch into stored drafts', async t => {
  const { page } = await run(t, false);
  await page.evaluate(() => { report(); report(); });
  assert.equal(await page.getByRole('button').count(), 0);
});

test('no implicit backup, attachments remain untouched, diagnostics hide previews', async t => {
  const { page, click, dialog, button } = await run(t);
  await page.evaluate(() => { a.ctx.editor.setDraft('DRAFT'); report(); });
  await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.includes('このタブ')).click());
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
  await click('このタブに本文を退避');
  await click('閉じる');
  await page.reload();
  await click('草稿の復旧');
  await page.evaluate(() => {
    a.ctx.editor.state.set({ ...a.ctx.editor.snapshot, attachmentIds: ['SYNTHETIC'] });
    report();
  });
  assert.equal(await button('空の入力欄に戻す').count(), 0);
  await click('退避した本文を表示');
  await click('診断コードを表示');
  assert.equal(await page.getByRole('textbox').count(), 0);
  assert.doesNotMatch(await dialog.innerText(), /DRAFT|SYNTHETIC/);
  assert.equal(await page.evaluate(() => a.ctx.editor.snapshot.draft), '');
});

test('no active Session, then a new main binding is published after the crash', async t => {
  const { page, click, dialog } = await run(t);
  await page.evaluate(() => { select({}); report(); });
  assert.match(await dialog.innerText(), /草稿を取得できません/);
  await page.evaluate(() => { a.ctx.editor.setDraft('A'); select(a); });
  await click('このタブに本文を退避');
  assert.equal(await page.evaluate(k => JSON.parse(sessionStorage.getItem(k)).text, key), 'A');
});
