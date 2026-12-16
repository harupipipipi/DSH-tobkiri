import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { apply } from '../lib/index.js';

const saved = '{"extension":"@deepseek-ai/dsh-client-ui-schedule","version":"0.3.0-rc.1","id":"schedules"}\n';
function host(t) {
  const home = mkdtempSync(join(tmpdir(), 'test-screen-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, 'profiles', 'demo');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, '.tobkiri-start-screen.json');
  const origin = 'http://127.0.0.1:31415';
  let route;
  const scope = {
    inject: (_, fn) => fn(scope), effect: fn => fn(),
    webServer: { register: r => { route = r; }, getOrigin: () => origin },
    settings: { writable: true },
    profileContext: { name: 'demo', dir, home },
    clientModules: { graph: () => ({ release: { version: '0.3.0-rc.1' }, entries: [] }) },
  };
  apply(scope);
  assert.equal(route.auth, 'required');
  assert.equal(route.path, '/tobkiri/start-screen');
  async function call(input = { action: 'read' }, options = {}) {
    const req = Object.assign(Readable.from([Buffer.from(typeof input === 'string' ? input : JSON.stringify(input))]), {
      method: options.method ?? 'POST', socket: { remoteAddress: options.host ?? '127.0.0.1' },
      headers: { origin: options.origin ?? origin, 'content-type': options.type ?? 'application/json' },
    });
    const result = {};
    await route.handler(req, {
      writeHead(code, headers) { result.code = code; assert.equal(headers['Cache-Control'], 'no-store'); },
      end(payload) { result.data = JSON.parse(payload); },
    }, { principal: { kind: options.role ?? 'owner' }, signal: { aborted: !!options.aborted } });
    return result;
  }
  return { call, file, scope };
}

test('reads are inert and scoped to one authenticated local owner', async t => {
  const { call, file } = host(t);
  assert.equal((await call()).data.status, 'default');
  for (const opt of [{ host: '192.0.2.1' }, { role: 'guest' }, { method: 'GET' }, { type: 'text/plain' },
    { origin: 'null' }, { aborted: true }]) assert.ok((await call(undefined, opt)).code >= 400);
  assert.equal(existsSync(file), false);
});

test('no arbitrary URL, script, ambiguous path, uninstalled target or second profile', async t => {
  const { call, file } = host(t);
  const { token } = (await call()).data;
  for (const id of ['https://invalid.invalid', 'javascript:void(0)', '/../plugins', 'PLUGINS', 'plugins/',
    '%70lugins', 'unlisted', 'schedules', 'plugins', null, ['plugins']]) {
    assert.equal((await call({ action: 'save', id, token })).code, 400);
  }
  assert.equal((await call({ action: 'clear', token, profile: 'other' })).code, 400);
  assert.equal((await call('{"action":"clear","action":"read"}')).code, 400);
  assert.equal(existsSync(file), false);
});

test('invalid files never echo, auto-reset or load; only explicit, current reset can remove one', async t => {
  const { file, call, scope } = host(t);
  const stale = (await call()).data.token;
  for (const raw of [saved.replace('0.3.0-rc.1', '0.3.0-rc.2'), saved.replace('"id":', '"id":"a","id":'),
    saved.replace('schedules', 'plugins'), '{"route":"https://invalid.invalid/"}', 'javascript:alert(1)']) {
    writeFileSync(file, raw);
    const { data } = await call();
    assert.equal(data.status, 'invalid');
    assert.equal(data.selected, null);
    assert.equal(readFileSync(file, 'utf8'), raw);
    assert(!JSON.stringify(data).includes('invalid.invalid'));
  }
  writeFileSync(file, saved);
  assert.equal((await call({ action: 'clear', token: stale })).code, 409);
  const { token, status } = (await call()).data;
  assert.equal(status, 'missing');
  scope.settings.writable = false;
  assert.equal((await call({ action: 'clear', token })).code, 403);
  assert.equal(readFileSync(file, 'utf8'), saved);
  scope.settings.writable = true;
  assert.equal((await call({ action: 'clear', token })).code, 200);
  assert(!existsSync(file));
});

test('a linked preference is never followed or cleared', async t => {
  const { call, file } = host(t);
  writeFileSync(file + '.other', saved);
  symlinkSync(file + '.other', file);
  assert.equal((await call()).code, 503);
  assert.equal(readFileSync(file + '.other', 'utf8'), saved);
});

test('client checks both ledgers and the actual owner, active winner, release and artifact revision', () => {
  const extension = '@deepseek-ai/dsh-client-ui-plugin-manager';
  const choice = { id: 'plugins', extension, version: '0.3.0-rc.1', rev: 'af33b004b56c' };
  const module = { id: extension, rev: choice.rev };
  const main = { module: extension, options: { key: 'plugins' } };
  const side = { module: extension, options: { id: 'plugins' } };
  const entries = { main: [main], 'sidebar.panellist': [side] };
  const winners = { main: [main], 'sidebar.panellist': [side] };
  let live;
  const scope = {
    inject: (_, fn) => fn(scope), effect: fn => fn(),
    slots: {
      inject: (_, fn) => fn(), register: spec => { live = spec.inject().live; },
      entries: key => entries[key], entriesOfSlot: key => winners[key],
    },
    modules: {
      manifest: { release: { version: choice.version }, modules: [module] },
      entries: { state: { getSnapshot: () => ({ syncing: false, failures: [] }) } },
    },
  };
  runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    document: { readyState: 'complete' }, location: { hostname: '127.0.0.1' },
    window: { __ModuleLoader__: { load: bundle => bundle.factory(() => ({})).apply(scope) } },
  });
  const matches = () => live({ choices: [choice] }, choice.id);
  assert(matches());
  for (const extra of [main, { ...main, options: { key: '/plugins' } }, { ...main, options: { key: '%70lugins' } }]) {
    entries.main.push(extra);
    assert(!matches());
    entries.main.pop();
  }
  entries['sidebar.panellist'].push(side);
  assert(!matches());
  entries['sidebar.panellist'].pop();
  winners.main = [];
  assert(!matches());
  winners.main = [main];
  main.module = 'another';
  assert(!matches());
  main.module = extension;
  module.rev = 'deadbeef0000';
  assert(!matches());
  module.rev = choice.rev;
  const newer = { ...choice, version: '0.3.0-rc.3' };
  scope.modules.manifest.release.version = newer.version;
  assert(live({ choices: [newer] }, newer.id));
  assert(!matches());
  scope.modules.manifest.release.version = '0.3.0-rc.2';
  assert(!live({ choices: [{ ...newer, version: '0.3.0-rc.2' }] }, newer.id));
  scope.modules.manifest.release.version = 'unsupported';
  assert(!matches());
});
