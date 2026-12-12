import assert from 'node:assert/strict';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { apply } from '../lib/index.js';

// Exercise the actual review function injected by the browser bundle.
let read;
const scope = {
  inject: (_, fn) => fn(scope),
  slots: { inject: (_, fn) => fn(), register: slot => { read = slot.inject().read; } },
};
runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
  location: { hostname: '127.0.0.1' }, TextDecoder,
  window: { __ModuleLoader__: { load: mod => mod.factory(() => ({})).apply(scope) } },
});
const inspect = obj => read(new Blob([JSON.stringify({ mcpServers: obj })]));
const item = url => ({ type: 'http', url });
const url = 'http://127.0.0.1:46533/mcp';
const marker = 'FAKE_VALUE_NOT_A_CREDENTIAL';
const approval = 'add-disabled-loopback-v1';
const targets = [{ family: 4, port: 46533 }, { family: 6, port: 46534 }];

test('review retains only bounded integers or fixed exclusion codes', async () => {
  const rows = await inspect({
    [marker]: item(url), next: { type: 'streamable-http', url: 'http://[::1]:46534/mcp' },
    third: item(url), shell: { type: 'stdio', command: marker, args: [marker] },
    header: { ...item(url), headers: { Authorization: marker } },
    field: { ...item(url), [marker]: marker }, noType: { url }, malformed: null,
  });
  assert.deepEqual(structuredClone(rows), [
    { target: targets[0] }, { target: targets[1] }, { skip: 'duplicate' }, { skip: 'command' },
    { skip: 'auth' }, { skip: 'shape' }, { skip: 'shape' }, { skip: 'shape' },
  ]);
  assert(!JSON.stringify(rows).includes(marker));
});

test('reject, never normalize or strip an unreviewed part of a URL', async () => {
  for (const text of [url + '?key=' + marker, url + '#x', url + '/', url + '\n',
    'http://' + marker + '@127.0.0.1:46533/mcp', 'http://[::ffff:127.0.0.1]:46533/mcp',
    'http://localhost:46533/mcp', 'http://2130706433:46533/mcp', 'http://127.1:46533/mcp',
    'http://127.0.0.1:46533/a/../mcp', 'http://127.0.0.1:46533/%6dcp', 'https://invalid.invalid/mcp',
    'http://127.0.0.1:04653/mcp', 'http://127.0.0.1:1023/mcp', 'http://127.0.0.1:65536/mcp',
  ]) assert.equal((await inspect({ x: item(text) }))[0].skip, 'url');
  for (const port of [1024, 65535]) {
    assert.equal((await inspect({ x: item('http://[::1]:' + port + '/mcp') }))[0].target.port, port);
  }
});

test('fail closed for ambiguous, malformed, oversized or non-MCP inputs', async () => {
  const valid = JSON.stringify({ mcpServers: { x: item(url) } });
  for (const doc of [
    valid.slice(0, -2), valid.replace('"url":', '"u\\u0072l":"BAD","url":'),
    valid.replace('{"mcpServers"', '{"projects":{},"mcpServers"'), new Uint8Array([255]),
    '{"mcpServers":{}}', '[{"mcpServers":{}}]',
  ]) assert.equal(await read(new Blob([doc])), undefined);
  assert.equal(await inspect(Array.from({ length: 33 }, () => item(url))), undefined);
  assert.equal(await inspect(Object.fromEntries(Array.from({ length: 33 }, (_, i) => [i, item(url)]))), undefined);
  let opened = false;
  await read({ size: 65537, arrayBuffer: () => { opened = true; } });
  assert(!opened);
});

function host(t) {
  const home = mkdtempSync(join(tmpdir(), 'mcp-import-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, 'profiles/web');
  const patchPath = join(dir, 'cordis.patch.yml');
  mkdirSync(dir, { recursive: true });
  writeFileSync(patchPath, '[]');
  const origin = 'http://127.0.0.1:31415';
  const row = { options: { id: 'mcp-manager', name: '@deepseek-ai/dsh-mcp-manager' } };
  // An existing enabled record must not even be inspected by our callback.
  const servers = Object.defineProperty({ keep: Object.freeze({ enabled: true }) }, 'running', {
    enumerable: true, get() { throw Error('Existing server value read'); },
  });
  const current = { servers };
  let route, writes = 0;
  const ctx = {
    inject: (_, fn) => fn(ctx), effect: fn => fn(),
    webServer: { getOrigin: () => origin, register: r => { route = r; } },
    profileContext: { name: 'web', home, dir, patchPath, overlayPaths: [] },
    settings: { writable: true, documentPath: patchPath },
    configEditor: {
      documentPath: patchPath, entries: () => [row],
      edit: async (entry, change) => {
        assert.equal(entry, row);
        assert.equal(change(current), current);
        writes++;
      },
    },
  };
  apply(ctx);
  assert.equal(route.auth, 'required');
  assert.equal(route.path, '/tobkiri/mcp-import-guard');
  const call = async (input = { approval, targets }, opt = {}) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(input))]), {
      socket: { remoteAddress: opt.host ?? '127.0.0.1' }, method: opt.method ?? 'POST',
      headers: { origin: opt.origin ?? origin, 'content-type': opt.mime ?? 'application/json' },
    });
    const result = {};
    const res = {
      writeHead(code, headers) { result.code = code; assert.equal(headers['Cache-Control'], 'no-store'); },
      end(value) { result.data = JSON.parse(value); },
    };
    await route.handler(req, res, { principal: { kind: opt.role ?? 'owner' }, signal: { aborted: !!opt.aborted } });
    return result;
  };
  return { call, ctx, servers, writes: () => writes };
}

test('one atomic edit adds disabled entries only, without reading an existing server', async t => {
  const { call, servers, writes } = host(t);
  const before = Object.getOwnPropertyDescriptor(servers, 'running');
  const result = await call();
  assert.equal(result.code, 200);
  assert.equal(writes(), 1);
  assert.deepEqual(Object.getOwnPropertyDescriptor(servers, 'running'), before);
  assert.deepEqual(servers.keep, { enabled: true });
  assert.equal(Object.keys(servers).length, 4);
  assert.equal(result.data.names.length, 2);
  for (const [i, name] of result.data.names.entries()) {
    assert.match(name, /^mcp_[0-9a-f]{28}$/);
    assert.deepEqual(servers[name], { transport: 'streamable-http', enabled: false,
      url: i === 0 ? url : 'http://[::1]:46534/mcp' });
  }
});

test('owner, direct local peer, origin, opt-in, type and bounds are mandatory', async t => {
  const { call, writes } = host(t);
  for (const option of [{ role: 'guest' }, { host: '192.0.2.1' }, { origin: 'null' }, { aborted: true },
    { mime: 'text/plain' }, { method: 'GET' }]) assert.ok((await call(undefined, option)).code >= 400);
  for (const doc of [{ targets }, { approval, targets, extra: marker }, { approval, targets: [] },
    { approval, targets: [targets[0], targets[0]] }, { approval, targets: [{ family: 4, port: 1023 }] },
    { approval, targets: [{ family: 6, port: 65536 }] }, { approval, targets: [{ ...targets[0], enabled: true }] },
    { approval, targets: [{ ...targets[0], name: 'running' }] }, { approval, targets: [{ ...targets[0], url }] },
    { approval, targets: [{ family: 4, port: '46533' }] }, { approval, targets: [{ family: '4', port: 46533 }] },
    { approval, targets: [{ command: marker }] }, marker.repeat(100)]) {
    assert.ok((await call(doc)).code >= 400);
  }
  assert.equal(writes(), 0);
});

test('refuse overlays, shared or linked patches and a different or read-only profile', async t => {
  const { call, ctx, writes } = host(t);
  const p = ctx.profileContext;
  for (const change of [{ name: 'elsewhere' }, { overlayPaths: ['extra'] }, { dir: p.home }]) {
    ctx.profileContext = { ...p, ...change };
    assert.equal((await call()).code, 409);
  }
  ctx.profileContext = p;
  ctx.settings.writable = false;
  assert.equal((await call()).code, 409);
  ctx.settings.writable = true;
  const alias = join(p.home, 'other.yml');
  linkSync(p.patchPath, alias);
  assert.equal((await call()).code, 409);
  rmSync(alias);
  writeFileSync(join(p.home, 'cordis.patch.yml'), '[]');
  assert.equal((await call()).code, 409);
  assert.equal(writes(), 0);
});

test('recheck scope under the editor lock; do not expose error details or retry', async t => {
  const { call, ctx } = host(t);
  let attempts = 0;
  ctx.configEditor.edit = async (_, change) => {
    attempts++;
    writeFileSync(join(ctx.profileContext.home, 'cordis.patch.yml'), '[]');
    assert.throws(() => change({ servers: {} }));
    throw Error(marker);
  };
  assert.deepEqual(await call(), { code: 503, data: {} });
  assert.equal(attempts, 1);
});
