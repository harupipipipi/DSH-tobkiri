import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';

let entry;
globalThis.window = { __ModuleLoader__: { load(module) { entry = module; } } };
try { await import('../lib/client.js'); } finally { delete globalThis.window; }
const plugin = entry.factory(name => { assert.equal(name, 'react'); return {}; });
const { metadata, inspect, render, same, mask, RuleError } = plugin.policy();
const bytes = text => new TextEncoder().encode(text);
const refusal = fn => assert.throws(fn, e => e instanceof RuleError && !e.message.includes('DUMMY'));
const source = { name: 'sample.log', type: 'text/plain', size: 173 };

test('one short literal filename and matching format, not a path or credentials store', () => {
  assert.equal(metadata(source).kind, 'log');
  for (const name of ['記録 1.txt', 'a.ini', 'notes.conf', 'sample.LOG']) metadata({ ...source, name, type: '' });
  metadata({ ...source, type: 'text/x-log', size: 32768 });
  for (const name of ['.env', '.env.txt', 'auth.ini', 'credentials.txt', 'id_rsa.txt', 'example.pem',
    '.note.txt', 'note.md', '../note.log', 'a\\b.log', 'DUMMY\u202E.txt', 'test.log.exe', 'test?.log'])
    refusal(() => metadata({ ...source, name }));
  for (const changed of [{ size: 0 }, { size: 32769 }, { size: -1 }, { size: NaN }, { type: 'image/png' },
    { name: 'note.txt', type: 'text/x-log' }, { webkitRelativePath: 'folder/note.log' }])
    refusal(() => metadata({ ...source, ...changed }));
});

test('refuse unsupported, partial and ambiguous scans, including split private material', () => {
  for (const value of [
    '', ' \t', 'DUMMY\u0000', 'A\rB', 'AA\u2028BB', 'A\u2066B', '%PDF-1.4', '-----BEGIN DUMMY-----',
    'AA\n-----BEGIN PRIVATE KEY-----\nDUMMY', 'next=foo\\\nDUMMY', 'a'.repeat(1025),
    'hello\n'.repeat(321), 'word '.repeat(6600),
  ]) refusal(() => inspect(bytes(value)));
  refusal(() => inspect(Uint8Array.of(0x61, 0xc0, 0x80)));
  refusal(() => inspect(Uint8Array.of(0xff, 0xfe, 0x41, 0x00)));
  assert.equal(inspect(bytes('hello\n'.repeat(320))).rows.length, 320);
});

test('locked whole-line candidates have reasons but no original values in the review', () => {
  const samples = [
    'Authorization: Bearer DUMMY', 'set-cookie: sid=DUMMY', 'api_key = DUMMY',
    '{"access_token": "DUMMY"}', 'https://DUMMY.invalid/demo', 'dsn=DUMMY',
    'ghp_DUMMYEXAMPLE', 'AKIADUMMYEXAMPLE', 'sk-DUMMYEXAMPLE', 'export FOO=DUMMY',
    'ＳＥＣＲＥＴ：DUMMY', 'DUMMY_REPEATED_PLACEHOLDER_001', 'DUMMY@example.invalid',
  ];
  const review = inspect(bytes(samples.join('\n')));
  assert.equal(review.rows.length, samples.length);
  assert(review.rows.every(r => r.risk && r.preview === mask));
  assert(!JSON.stringify(review).includes('DUMMY'));
  const result = render(review, new Set());
  assert.equal(result.changes, samples.length);
  assert.equal(result.copy, samples.map(() => mask).join('\n'));
  refusal(() => render(review, new Set([0])));
});

test('diff preserves unaffected Unicode, line endings, UTF-8 BOM and terminal blank lines', () => {
  const input = '\uFEFF先頭\r\npassword=DUMMY\n内部メモ\r\n\r\n最後\n';
  const review = inspect(bytes(input));
  const result = render(review, new Set([2]));
  assert.deepEqual(result.lines, ['先頭', mask, mask, '', '最後']);
  assert.equal(result.changes, 2);
  assert.equal(result.copy, '\uFEFF先頭\r\n[REDACTED]\n[REDACTED]\r\n\r\n最後\n');
  assert.equal(render(review, new Set()).changes, 1);
  for (const i of [-1, 3, 5, 1.5]) refusal(() => render(review, new Set([i])));
  const plain = inspect(bytes('no matches\nnot automatically safe'));
  assert.equal(render(plain, new Set()).changes, 0);
  assert.equal(render(plain, new Set([1])).copy, 'no matches\n[REDACTED]');
});

test('content revision uses all bytes as well as the selected name, MIME and size', () => {
  function version(txt) {
    return { ...source, size: bytes(txt).length, digest: createHash('sha256').update(bytes(txt)).digest() };
  }
  const first = version('token=DUMMY_1');
  assert.equal(same(first, version('token=DUMMY_1')), true);
  for (const changed of [version('token=DUMMY_2'), { ...first, type: '' }, { ...first, name: 'copy.txt' },
    { ...first, size: first.size + 1 }, { ...first, digest: first.digest.subarray(0, 22) }])
    assert.equal(same(first, changed), false);
});

test('Host has no service or route; Client requests only the sidebar slot', async () => {
  const host = await import('../lib/index.js');
  assert.deepEqual(Object.keys(host), ['apply']);
  host.apply(new Proxy({}, { get() { assert.fail('Host service access'); } }));
  assert.deepEqual(plugin.inject, ['slots']);
  const registered = [];
  const ctx = { slots: { inject: (key, run) => run(), register: row => registered.push(row.name) } };
  try {
    globalThis.location = { hostname: 'remote.invalid' };
    plugin.apply(ctx);
    globalThis.window = { __DSH_HOST_PATHS__: {} };
    location.hostname = '127.0.0.1';
    plugin.apply(ctx);
    assert.deepEqual(registered, []);
    globalThis.HTMLDialogElement = class { showModal() {} };
    globalThis.window = {};
    plugin.apply(ctx);
    assert.deepEqual(registered, ['sidebar.footer.action']);
  } finally {
    delete globalThis.window;
    delete globalThis.location;
    delete globalThis.HTMLDialogElement;
  }
});
