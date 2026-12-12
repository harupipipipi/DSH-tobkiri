// Run: node --test src-tauri/src/controls/link-preview.test.mjs
// No DOM packages, live URL, clipboard, or Tauri required. Run the actual
// injected link handlers against a minimal, inert event and navigation sink.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const rust = readFileSync(new URL('../controls.rs', import.meta.url), 'utf8');
const review = readFileSync(new URL('./link-preview.js', import.meta.url), 'utf8');
assert.match(rust, /let link_preview = include_str!\("controls\/link-preview.js"\);/);
const helpers = ['dom_make', 'copier'].map(name =>
  rust.split('fn ' + name + '()')[1].split('r#"')[1].split('"#')[0]);
const handlers = rust.slice(rust.indexOf('  function isExternal('), rust.indexOf('  function start()'));
assert.ok(handlers.includes('{link_preview}') && handlers.includes('window.open ='));
const script = helpers.join('\n') + '\n' + handlers
  .replaceAll('{{', '{').replaceAll('}}', '}').replaceAll('{SCHEME}', 'dsh-window')
  .replace('{link_preview}', () => review);

function fixture(kind = 'assistant-step', target = 'https://actual.invalid/a?q=1#page') {
  const messages = [], copies = [], sidebars = [], calls = [];
  const listeners = new Map();
  const listen = (name, fn) => listeners.set(name, [...listeners.get(name) || [], fn]);
  const emit = (name, event) => (listeners.get(name) || []).forEach(fn => fn(event));
  const window = {
    location: new URL('http://127.0.0.1:4000/'), isSecureContext: true,
    addEventListener: listen,
    removeEventListener: (name, fn) => listeners.set(name, listeners.get(name).filter(f => f !== fn))
  };
  class Event {
    constructor(type, init) { Object.assign(this, { type, button: 0, isTrusted: true }, init); }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { this.stopped = true; }
    stopImmediatePropagation() { this.stopped = true; }
  }
  class Element {
    constructor(tag) {
      this.tag = tag; this.isConnected = true; this.dataset = {}; this.style = {};
      this.children = []; this.textContent = ''; this.handlers = {};
    }
    appendChild(el) { this.children.push(el); el.parent = this; }
    removeChild(el) { this.children.splice(this.children.indexOf(el), 1); }
    closest(selector) {
      if (selector === 'a[href]' && this.tag === 'a') return this;
      if (selector === '[data-chat-flow-kind]' && this.dataset.chatFlowKind) return this;
      return this.parent?.closest(selector);
    }
    addEventListener(name, fn) { this.handlers[name] = fn; }
    setAttribute(name, value) { this[name] = value; }
    focus() { document.activeElement = this; }
    showModal() { this.open = true; }
    close() { this.open = false; }
    select() { assert.equal(this.parent.tag, 'dialog'); copies.push(this.value); }
    dispatchEvent(e) {
      e.target = this;
      emit('capture:' + e.type, e);
      if (e.stopped) return e;
      this.handlers[e.type]?.(e);
      if (!e.stopped) emit(e.type, e);
      return e;
    }
    click(opts) { return this.dispatchEvent(new Event('click', opts)); }
  }
  const document = {
    body: new Element('body'), documentElement: { lang: 'en' },
    createElement: tag => new Element(tag), execCommand: action => action === 'copy',
    addEventListener: (name, fn, capture) => {
      assert.equal(capture, true);
      listen('capture:' + name, fn);
    }
  };
  const navigator = { clipboard: { writeText: async v => { copies.push(v); } } };
  runInNewContext(script, { document, navigator, window, URL, MouseEvent: Event,
    paint() {}, signal(verb) { messages.push(verb); } });
  const row = new Element('div'), anchor = new Element('a'), nested = new Element('span');
  row.dataset.chatFlowKind = kind;
  row.dataset.chatNodeKey = 'node:1';
  row.appendChild(anchor); anchor.appendChild(nested);
  anchor.href = new URL(target, window.location.href).href;
  anchor.textContent = '<b>Display</b> https://other.invalid/';
  function dialog() {
    const box = document.body.children.at(-1);
    const [cancel, copy, open] = box.children.at(-1).children;
    return { box, cancel, copy, open, values: box.children.map(n => n.textContent) };
  }
  function owner(route) {
    anchor.addEventListener('click', e => {
      // Pinned MarkdownAnchor: unmodified click is handled by the owner,
      // which chooses the sidebar or window.open. No external call occurs.
      calls.push(e.type);
      e.preventDefault();
      if (route === 'sidebar') sidebars.push(anchor.href);
      else window.open(anchor.href, '_blank', 'noopener,noreferrer');
    });
  }
  const key = (key, shiftKey = false) => emit('keydown', new Event('keydown', { key, shiftKey }));
  return { anchor, nested, row, messages, calls, sidebars, copies, owner, document, window,
    dialog, key, aux: (type, button) => nested.dispatchEvent(new Event(type, { button })) };
}

const expected = f => ['open?url=' + encodeURIComponent(f.anchor.href)];

test('inspect a nested AI link as text; copy and cancel never delegate or navigate', async () => {
  const f = fixture();
  f.owner('sidebar');
  assert.ok(f.nested.click().defaultPrevented);
  const d = f.dialog();
  assert.ok(d.box.open);
  assert.ok(d.values.includes(f.anchor.textContent) && d.values.includes(f.anchor.href));
  assert.ok(d.values.includes('https://actual.invalid'));
  assert.equal(f.document.activeElement, d.cancel);
  f.key('Tab', true); assert.equal(f.document.activeElement, d.open);
  f.key('Tab'); assert.equal(f.document.activeElement, d.cancel);
  d.copy.click();
  await Promise.resolve();
  f.key('Escape');
  assert.equal(d.box.open, false);
  assert.equal(f.document.activeElement, f.anchor);
  assert.deepEqual(f.copies, [f.anchor.href]);
  assert.deepEqual([...f.messages, ...f.calls, ...f.sidebars], []);
});

test('ordinary approval invokes the original DSH owner exactly once, preserving its preference', () => {
  for (const route of ['sidebar', 'browser']) {
    const f = fixture();
    f.owner(route);
    f.anchor.click({ detail: 0 }); // keyboard activation
    assert.deepEqual(f.calls, []);
    f.dialog().open.click({ isTrusted: false });
    assert.deepEqual(f.calls, []);
    f.dialog().open.click();
    assert.deepEqual(f.calls, ['click']);
    assert.deepEqual(f.messages, route === 'browser' ? expected(f) : []);
    assert.deepEqual(f.sidebars, route === 'sidebar' ? [f.anchor.href] : []);
    f.anchor.click();
    f.dialog().cancel.click();
    assert.equal(f.calls.length, 1);
  }
});

test('tool and modified activations are held; only Open can use the checked verb', () => {
  for (const trigger of [f => f.anchor.click(), f => f.anchor.click({ metaKey: true }),
    f => f.aux('auxclick', 1), f => f.aux('contextmenu', 2)]) {
    const f = fixture('tool-call');
    assert.ok(trigger(f).defaultPrevented);
    assert.deepEqual(f.messages, []);
    f.dialog().open.click();
    assert.deepEqual(f.messages, expected(f));
  }
});

test('clipboard fallback is inside the modal; mailto and copy/cancel stay distinct', () => {
  const f = fixture('tool-call', 'mailto:feedback@example.invalid');
  f.window.isSecureContext = false;
  f.anchor.click();
  f.dialog().copy.click();
  f.dialog().cancel.click();
  assert.deepEqual(f.copies, [f.anchor.href]);
  assert.deepEqual(f.messages, []);
  f.anchor.click();
  f.dialog().open.click();
  assert.deepEqual(f.messages, expected(f));
});

test('changed, detached, or recycled sources do not inherit an approval', () => {
  for (const mutate of [f => f.anchor.href += '?changed', f => f.anchor.isConnected = false,
    f => f.row.dataset.chatNodeKey = 'node:2', f => f.row.dataset.chatFlowKind = 'user']) {
    const f = fixture();
    f.owner('browser');
    f.anchor.click();
    mutate(f);
    f.dialog().open.click();
    assert.ok(f.dialog().open.disabled);
    assert.deepEqual([...f.messages, ...f.calls], []);
  }
});

test('user and non-chat links retain their desktop route; internal and file delegates stay untouched', () => {
  for (const kind of ['user', 'steering', '']) {
    const f = fixture(kind);
    f.anchor.click();
    assert.deepEqual(f.messages, expected(f));
    assert.equal(f.document.body.children.length, 0);
  }
  for (const target of ['/session/1', 'http://tauri.localhost/']) {
    const f = fixture('assistant-step', target);
    assert.ok(!f.anchor.click().defaultPrevented);
    assert.equal(f.document.body.children.length, 0);
    assert.deepEqual(f.messages, []);
  }
  const f = fixture();
  const file = f.document.createElement('button');
  f.row.appendChild(file);
  assert.ok(!file.click().defaultPrevented);
  assert.deepEqual(f.messages, []);
});

test('unsupported external targets cannot use the host verb or create a preview', () => {
  const f = fixture('tool-call', 'unsupported:inert');
  assert.ok(f.anchor.click().defaultPrevented);
  assert.deepEqual(f.messages, []);
  assert.equal(f.document.body.children.length, 0);
});

test('focus restoration cannot transfer the confirmation to a newly rendered URL', () => {
  const f = fixture();
  f.owner('browser');
  f.anchor.click();
  f.anchor.focus = () => { f.anchor.href += '#updated'; };
  f.dialog().open.click();
  assert.deepEqual([...f.messages, ...f.calls], []);
});

test('normalized IDN and port are explicit; a second click cannot replace the pending URL', () => {
  const f = fixture('assistant-step', 'https://例え.invalid:8443/test');
  f.anchor.click();
  const second = f.document.createElement('a');
  second.href = 'https://different.invalid/';
  f.row.appendChild(second);
  assert.ok(second.click().defaultPrevented);
  assert.ok(f.dialog().values.includes('https://xn--r8jz45g.invalid:8443'));
  assert.ok(f.dialog().values.includes(f.anchor.href));
  f.dialog().open.click();
  assert.deepEqual(f.messages, expected(f));
});
