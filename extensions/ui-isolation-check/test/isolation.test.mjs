import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { getEventListeners } from 'node:events';
import { sample, launch } from '../lib/client.cjs';

const origin = 'http://127.0.0.1:8111';
test('the only sample pins its renderer and style; no URL or Host capabilities', () => {
  const html = sample(origin, 'e'.repeat(32));
  const policy = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  const digest = source => createHash('sha256').update(source).digest('base64');
  assert(policy.includes("script-src 'sha256-" + digest(html.match(/<script [^>]+>([^]+)<\/script>/)[1]) + "'"));
  assert(policy.includes("style-src 'sha256-" + digest(html.match(/<style>([^]+)<\/style>/)[1]) + "'"));
  for (const field of ['default-src', 'connect-src', 'base-uri', 'form-action', 'worker-src', 'frame-src']) {
    assert(policy.includes(field + " 'none'"));
  }
  assert.doesNotMatch(html, /src=|href=|__ModuleLoader__|localStorage|sessionStorage|\bfetch\b/);
});

// Synthetic DOM and clock: only the shipped hello → ready → expand
// exchange, lifecycle and absence of a handshake are modelled.
function open(mode = 'view', supported = true) {
  const events = [], timers = new Map(), outgoing = [];
  let now = 0, next = 0;
  const frame = {
    sandbox: '', srcdoc: '', allow: '', contentWindow: {},
    setAttribute(key, value) { this[key] = value; },
    remove() { this.isConnected = false; },
  };
  if (!supported) delete frame.sandbox;
  const host = { append(value) { assert.equal(value, frame); frame.isConnected = true; } };
  const doc = Object.assign(new EventTarget(), { hidden: false, createElement: () => frame });
  const win = Object.assign(new EventTarget(), {
    isSecureContext: true, location: { origin }, document: doc, crypto, MessageChannel,
    performance: { now: () => now },
    setTimeout(fn, ms) { timers.set(++next, { fn, ms }); return next; },
    clearTimeout(id) { timers.delete(id); },
  });
  const controller = new AbortController();
  const port = {
    closed: false, close() { this.closed = true; },
    postMessage(item) { outgoing.push(item); },
  };
  const stop = launch({ host, signal: controller.signal, mode, seconds: 10, show: e => events.push(e) }, win);
  const mount = frame.srcdoc.match(/data-mount="([0-9a-f]+)"/)?.[1];
  const packet = type => ({ v: 1, mount, type });
  function hello() {
    win.dispatchEvent(Object.assign(new Event('message'), {
      source: frame.contentWindow, origin: 'null', data: packet('hello'), ports: [port],
    }));
    assert.deepEqual(outgoing, [packet(mode)]);
    assert.equal(getEventListeners(win, 'message').length, 0);
  }
  function send(type) { port.onmessage({ data: packet(type), ports: [] }); }
  function tick(ms) {
    assert.equal(timers.size, 1);
    const timer = [...timers.values()][0];
    assert(timer.ms <= ms && timer.ms > 0);
    now += ms;
    timer.fn();
  }
  function empty() {
    assert.equal(timers.size, 0);
    assert(!frame.isConnected);
    if (outgoing.length) {
      assert.equal(port.onmessage, null);
      assert.equal(port.onmessageerror, null);
      assert.equal(port.closed, true);
    }
    for (const [target, name] of [[win, 'message'], [win, 'pagehide'], [doc, 'visibilitychange'], [controller.signal, 'abort']]) {
      assert.equal(getEventListeners(target, name).length, 0, name);
    }
  }
  return { frame, events, win, doc, tick, controller, stop, hello, send, empty };
}

test('no fallback mount without sandbox support', () => {
  const run = open('view', false);
  assert.deepEqual(run.events, ['unsupported']);
  run.empty();
});
test('no handshake, or no ready after hello: bounded wait, closed port and listeners removed', () => {
  for (const received of [false, true]) {
    const run = open();
    if (received) run.hello();
    run.tick(3000);
    assert.deepEqual(run.events, ['wait', 'failed']);
    run.empty();
  }
});
test('fixed resize, explicit stop is idempotent, fresh mount on next start', () => {
  const a = open('expandOnce');
  assert.equal(a.frame.sandbox, 'allow-scripts');
  assert.equal(a.frame.referrerPolicy, 'no-referrer');
  assert(a.frame.allow.includes("camera 'none'"));
  a.hello();
  a.send('ready');
  assert.equal(a.frame.height, '168');
  a.send('expand');
  assert.equal(a.frame.height, '224');
  a.stop();
  a.stop();
  a.empty();
  assert.deepEqual(a.events, ['wait', 'ready', 'expanded', 'stopped']);
  const b = open();
  assert.notEqual(a.frame.srcdoc, b.frame.srcdoc);
  b.stop();
  b.empty();
});
test('active expiry leaves no callbacks or frame', () => {
  const run = open();
  run.hello();
  run.send('ready');
  run.tick(10000);
  assert.deepEqual(run.events, ['wait', 'ready', 'expired']);
  run.empty();
});
test('tab removal, page hide and visibility loss each close pending and ready mounts', () => {
  for (const ready of [false, true]) {
    for (const leave of [
      run => run.controller.abort(),
      run => run.win.dispatchEvent(new Event('pagehide')),
      run => { run.doc.hidden = true; run.doc.dispatchEvent(new Event('visibilitychange')); },
    ]) {
      const run = open();
      if (ready) { run.hello(); run.send('ready'); }
      leave(run);
      assert.equal(run.events.at(-1), 'stopped');
      run.empty();
    }
  }
});
