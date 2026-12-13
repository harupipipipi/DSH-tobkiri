import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

// Extract the static iframe that the shipped sidebar action would create.
// No browser profile, OS picker, disk data, network or actual download.
function frameScript() {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  let entry, launch, html;
  const window = { __ModuleLoader__: { load(spec) { entry = spec; } } };
  runInNewContext(source, {
    window, location: { hostname: 'localhost' }, HTMLDialogElement: class { showModal() {} },
    btoa, crypto: { getRandomValues: a => a.fill(1) },
  });
  const react = {
    createElement(type, props) {
      if (typeof type === 'function') type(props);
      if (type === 'iframe') html = props.srcDoc;
    },
    useRef: () => ({ current: null }), useLayoutEffect() {},
    useState: value => [typeof value === 'function' ? value() : true, () => {}],
  };
  entry.factory(() => react).apply({
    slots: { inject: (_, run) => run(), register: (_, action) => { launch = action; } },
  });
  launch({ wide: true });
  assert.match(html, /default-src 'none'/);
  return html.match(/<script nonce="[^"]+">([\s\S]+)<\/script>/)[1];
}
const script = frameScript();
const tick = () => new Promise(resolve => setImmediate(resolve));

// Real reviewer callbacks with controllable digest completion and in-memory Blobs.
function screen() {
  const controls = {}, urls = new Map(), saved = [], timers = [];
  let serial = 0, pause, again;
  function element(tag, id) {
    return {
      id, tag, children: [], files: [], disabled: false, hidden: false,
      set value(v) { if (v === '') this.files = []; },
      focus() {}, setAttribute() {}, append(...nodes) { this.children.push(...nodes); },
      replaceChildren(fragment) { this.children = fragment?.children ?? []; },
      contains(node) { return this === node || this.children.some(n => n.contains(node)); },
      cloneNode() { return element(tag, id); }, replaceWith(next) { controls[id] = next; },
      click() {
        if (tag !== 'a') return;
        saved.push({ name: this.download, blob: urls.get(this.href) });
        const replay = again;
        again = null;
        replay?.();
      },
    };
  }
  const by = id => controls[id] ??= element('control', id);
  class Reader {
    readAsArrayBuffer(file) {
      this.result = file.bytes.slice().buffer;
      queueMicrotask(() => this.onload?.());
    }
    abort() { this.onabort?.(); }
  }
  runInNewContext(script, {
    document: { getElementById: by, createElement: element, createDocumentFragment: () => element('fragment'),
      addEventListener() {} },
    window: { addEventListener() {} }, TextEncoder, TextDecoder, Uint8Array, Blob, FileReader: Reader,
    crypto: { subtle: { async digest(method, bytes) {
      assert.equal(method, 'SHA-256');
      const value = createHash('sha256').update(bytes).digest();
      if (pause) await pause.promise;
      return value;
    } } },
    URL: { createObjectURL(blob) { urls.set(++serial, blob); return serial; }, revokeObjectURL(id) { urls.delete(id); } },
    setTimeout(fn) { timers.push(fn); },
  });
  const box = i => by('list').children[i].children[0];
  const preview = () => by('list').children.map(r => r.children[2].textContent);
  async function deliver(picker, text, name = 'notes.txt') {
    const bytes = new TextEncoder().encode(text);
    picker.files = [{ name, type: 'text/plain', size: bytes.length, bytes }];
    picker.onchange?.();
    await tick();
  }
  return {
    by, box, preview, saved, urls, deliver,
    pick(action, ...args) { by(action).onclick(); return deliver(by('file'), ...args); },
    hold() { pause = Promise.withResolvers(); return pause.resolve; },
    replaySave() { again = () => by('save').onclick(); },
    releaseOne() { timers.shift()(); },
    drain() { timers.splice(0).forEach(fn => fn()); },
  };
}
function toggle(box, checked) { box.checked = checked; box.onchange(); }
const first = 'color=blue\nBlue';
const second = 'color=rose\nGold';

test('a detached row cannot remove a new manual mask behind the visible preview', async () => {
  const s = screen();
  await s.pick('choose', first);
  const old = s.box(1);
  toggle(old, true);
  s.by('cancel').onclick();
  await s.pick('choose', second);
  toggle(s.box(1), true);
  toggle(old, false);
  const preview = s.preview();
  assert.deepEqual(preview, ['[REDACTED]', '[REDACTED]']);
  toggle(s.by('consent'), true);
  await s.pick('check', second);
  s.by('save').onclick();
  assert.equal(s.saved.length, 1);
  assert.equal(await s.saved[0].blob.text(), preview.join('\n'));
});

test('rechecking retires previous authorization before file choice and during the digest', async () => {
  const s = screen();
  await s.pick('choose', first);
  toggle(s.by('consent'), true);
  await s.pick('check', first);
  assert(!s.by('save').disabled);
  const release = s.hold();
  s.by('check').onclick();
  const disabledWhenOpened = s.by('save').disabled;
  await s.deliver(s.by('file'), second);
  s.by('save').onclick(); // A stale activation cannot use the previous approval.
  release();
  await tick();
  assert.equal(s.saved.length, 0);
  assert(disabledWhenOpened);
  assert.equal(s.preview().length, 0);
  assert.match(s.by('status').textContent, /一致しません/);
});

test('a delayed picker or hash cannot resurrect a cancelled selection', async () => {
  const s = screen();
  await s.pick('choose', first);
  s.by('check').onclick();
  const old = s.by('file');
  s.by('cancel').onclick();
  await s.deliver(old, first);
  assert.equal(s.preview().length, 0);
  assert.equal(s.by('file').files.length, 0);
  const release = s.hold();
  await s.pick('choose', first);
  s.by('cancel').onclick();
  release();
  await tick();
  assert.equal(s.preview().length, 0);
  assert.equal(s.saved.length, 0);
});

test('a cancelled picker and its queued events cannot authorize or replace a later choice', async () => {
  const s = screen();
  await s.pick('choose', first);
  await s.pick('check', first);
  toggle(s.by('consent'), true);
  s.by('check').onclick();
  const old = s.by('file'), delayedCancel = old.oncancel;
  old.oncancel();
  assert.equal(s.preview().length, 0);
  s.by('save').onclick();
  assert.equal(s.saved.length, 0);
  s.by('choose').onclick();
  const current = s.by('file');
  delayedCancel();
  await s.deliver(old, first);
  assert.equal(s.preview().length, 0);
  await s.deliver(current, second);
  assert.deepEqual(s.preview(), ['[REDACTED]', 'Gold']);
  assert(s.by('save').disabled);
});

test('a mismatch in the confirmation view aborts instead of emitting a different copy', async () => {
  for (const change of [
    s => { s.by('list').children[1].children[2].textContent = '[REDACTED]'; },
    s => { s.box(1).checked = true; },
    s => { s.by('list').children.reverse(); },
    s => { s.by('filename').textContent = 'other.txt'; },
    s => { s.by('delta').textContent = 'other.txt'; },
  ]) {
    const s = screen();
    await s.pick('choose', first);
    await s.pick('check', first);
    toggle(s.by('consent'), true);
    change(s);
    s.by('save').onclick();
    assert.equal(s.saved.length + s.urls.size, 0);
    assert.equal(s.preview().length, 0);
  }
});

test('cleanup from a previous save cannot revoke the next copy', async () => {
  const s = screen();
  for (const text of [first, second]) {
    await s.pick('choose', text);
    toggle(s.by('consent'), true);
    await s.pick('check', text);
    s.by('save').onclick();
  }
  s.releaseOne();
  assert.deepEqual([...s.urls.values()], [s.saved[1].blob]);
  s.drain();
  assert.equal(s.urls.size, 0);
});

test('a save consumes the confirmation before dispatching a single sanitized copy', async () => {
  const s = screen();
  await s.pick('choose', first);
  await s.pick('check', first);
  toggle(s.by('consent'), true);
  s.replaySave();
  s.by('save').onclick();
  s.by('save').onclick();
  assert.equal(s.saved.length, 1);
  assert.equal(await s.saved[0].blob.text(), '[REDACTED]\nBlue');
  assert.equal(s.preview().length, 0);
  s.drain();
  assert.equal(s.urls.size, 0);
});

test('the proposed alternate name and visible lines match the UTF-8 copy, including BOM and newlines', async () => {
  for (const name of ['ReDaCtEd-CoPy.TxT', 'ＲＥＤＡＣＴＥＤ-ＣＯＰＹ.txt', 'redacted-review.txt']) {
    const s = screen();
    const text = '\uFEFF空\r\ncolor=blue\n花\r\n';
    await s.pick('choose', text, name);
    const expected = name === 'redacted-review.txt' ? 'redacted-copy.txt' : 'redacted-review.txt';
    assert(s.by('delta').textContent.includes(expected));
    assert.equal(s.by('filename').textContent, name);
    await s.pick('check', text, name);
    toggle(s.by('consent'), true);
    toggle(s.box(2), true);
    assert(s.by('save').disabled && !s.by('consent').checked);
    s.by('save').onclick();
    assert.equal(s.saved.length, 0);
    await s.pick('check', text, name);
    toggle(s.by('consent'), true);
    s.by('save').onclick();
    assert.equal(s.saved[0].name, expected);
    assert.deepEqual(new Uint8Array(await s.saved[0].blob.arrayBuffer()),
      new TextEncoder().encode('\uFEFF空\r\n[REDACTED]\n[REDACTED]\r\n'));
  }
});
