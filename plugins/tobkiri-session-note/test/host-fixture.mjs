// Supply only the DSH lifecycle/session/admission boundary. The plugin's
// route, request parser and SQLite implementation are the production ones.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../lib/index.js';

export function isolatedHome(t) {
  const savedHome = process.env.DSH_HOME;
  const home = mkdtempSync(join(tmpdir(), 'tobkiri-session-note-'));
  process.env.DSH_HOME = home;
  t.after(() => {
    if (savedHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  });
}

export async function serve(t) {
  let route;
  const peer = { principal: { kind: 'owner' }, signal: new AbortController().signal };
  const server = createServer((req, res) => {
    if (req.url === route.path) return route.handler(req, res, peer);
    if (req.url !== '/') res.writeHead(404);
    else res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><main></main>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const scope = {
    sessions: { get: id => ['one', 'two'].includes(id) ? { id } : undefined },
    get: name => name === 'sessionPersistence' ? { stat: async id => id === 'cold' ? { header: {} } : undefined } : undefined,
    webServer: { getOrigin: () => origin, register(definition) { route = definition; return () => { route = null; }; } },
    effect: register => register(),
  };
  apply({ inject: (names, run) => { assert.deepEqual(names, ['webServer', 'sessions']); run(scope); } });
  assert.equal(route.auth, 'required');
  assert.equal(route.kind, 'exact');
  t.after(() => server.close());
  return { origin, peer, url: origin + route.path };
}
