// No socket, profile, token or real settings are used. The registered Host
// handler receives synthetic, already admitted DSH owner requests.
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { apply } from '../lib/index.js';

export function profile(t) {
  const dir = mkdtempSync(join(tmpdir(), 'config-history-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function host(dir, mutate) {
  const origin = 'http://127.0.0.1:3000';
  let route;
  const scope = {
    profileContext: { dir },
    webServer: { getOrigin: () => origin, register(r) { route = r; return () => { route = null; }; } },
    settingsController: { mutate },
    effect: register => register(),
  };
  apply({ inject(names, start) {
    assert.deepEqual(names, ['webServer', 'profileContext', 'settingsController']);
    start(scope);
  } });
  assert.equal(route.auth, 'required');
  assert.equal(route.kind, 'exact');
  assert.equal(route.path, '/tobkiri/config-history');
  return async function call(input, principal = 'owner') {
    const req = Readable.from([Buffer.from(JSON.stringify(input))]);
    req.headers = { 'content-type': 'application/json', origin };
    req.socket = { remoteAddress: '127.0.0.1' };
    req.method = 'POST';
    let status, data;
    await route.handler(req, {
      writeHead(code, headers) { status = code; assert.equal(headers['Cache-Control'], 'no-store'); },
      end(bytes) { data = JSON.parse(bytes); },
    }, { principal: { kind: principal }, signal: new AbortController().signal });
    return { status, data };
  };
}
