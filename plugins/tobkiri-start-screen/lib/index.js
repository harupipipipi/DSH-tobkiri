import { createHash, createHmac, randomBytes } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Review a separate official Web artifact set for every supported release.
const releases = new Map([
  ['0.3.0-rc.1', {
    plugins: '0fad6320d976c3d4ccf66793d7215a4ca34ec8ff4621a628c2c81fda96cf82a4',
    schedules: 'c76488af806f3792aff4ae518a9a042be3b85fb45c55a594c10164732cb4483f',
  }],
  ['0.3.0-rc.3', {
    plugins: '9d75c17b7d3f36420020fa755d2a3d8d0d114db11eefaba7ac974dca90bfe56d',
    schedules: 'c76488af806f3792aff4ae518a9a042be3b85fb45c55a594c10164732cb4483f',
  }],
]);
// Reviewed npm Web artifacts. A module name or the registry's display label
// alone is not an identity. Never resolve an import from a stored string.
const panels = [
  { id: 'plugins', extension: '@deepseek-ai/dsh-client-ui-plugin-manager' },
  { id: 'schedules', extension: '@deepseek-ai/dsh-client-ui-schedule' },
];

function identity({ id, extension }, version) {
  return { extension, version, id };
}

function catalog(modules) {
  const graph = modules.graph();
  const version = graph.release?.version;
  const hashes = releases.get(version);
  if (!hashes) return [];
  const result = [];
  for (const panel of panels) {
    const rows = graph.entries.filter(row => row.id === panel.extension);
    if (rows.length !== 1 || !/^[0-9a-f]{12}$/.test(rows[0].rev)) continue;
    try {
      const path = modules.clientPath(panel.extension);
      if (!path || !path.endsWith(join('lib', 'client.js'))) continue;
      const pkg = JSON.parse(readFileSync(join(dirname(path), '..', 'package.json'), 'utf8'));
      if (pkg.name !== panel.extension || pkg.version !== version) continue;
      const hash = createHash('sha256').update(readFileSync(path)).digest('hex');
      if (hash === hashes[panel.id]) result.push({ ...identity(panel, version), rev: rows[0].rev });
    } catch { /* A file missing during a hot reload is not selectable. */ }
  }
  return result;
}

function location(p) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(p.name) ||
      p.dir !== join(p.home, 'profiles', p.name) ||
      realpathSync(p.dir) !== join(realpathSync(p.home), 'profiles', p.name)) throw Error('unsupported profile');
  return join(p.dir, '.tobkiri-start-screen.json');
}

const encode = ({ extension, version, id }) => JSON.stringify({ extension, version, id }) + '\n';
function state(scope, key, path) {
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (file && (!file.isFile() || file.nlink !== 1 || file.size > 2048)) throw Error('unsupported selection');
  const raw = file ? readFileSync(path, 'utf8') : undefined;
  // Canonical bytes reject duplicates, unknown fields, versions, URLs and
  // scripts without ever interpreting file contents or returning them.
  const preference = [...releases.keys()].flatMap(version => panels.map(panel => identity(panel, version)))
    .find(entry => encode(entry) === raw);
  const choices = catalog(scope.clientModules);
  // A stored choice from the other release is preserved, never reinterpreted.
  const selected = choices.find(item => item.id === preference?.id && item.version === preference.version);
  const profile = scope.profileContext.name;
  const token = createHmac('sha256', key).update(JSON.stringify([profile, raw, choices])).digest('hex');
  return { profile, token, choices, selected: selected?.id ?? null,
    status: !file ? 'default' : !preference ? 'invalid' : !selected ? 'missing' : 'saved' };
}

// A read has no side effects. Create a temporary file only for an explicit
// change; the exclusive name serializes other local writers during the check.
function change(scope, key, path, input, send) {
  const temp = path + '.pending';
  const fd = openSync(temp, 'wx', 0o600);
  let moved = false, closed = false;
  try {
    const current = state(scope, key, path);
    if (input.token !== current.token) return send(409);
    const selection = current.choices.find(entry => entry.id === input.id);
    if (input.action === 'save' && !selection) return send(400);
    if (selection) writeFileSync(fd, encode(selection));
    closeSync(fd);
    closed = true;
    if (selection) {
      renameSync(temp, path);
      moved = true;
    } else if (current.status !== 'default') unlinkSync(path);
    return send(200, state(scope, key, path));
  } finally {
    if (!moved) {
      if (!closed) closeSync(fd);
      unlinkSync(temp);
    }
  }
}

async function handle(scope, key, req, res, peer) {
  const send = (status, data = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  const origin = scope.webServer.getOrigin();
  if (peer?.principal?.kind !== 'owner' || peer.signal.aborted ||
      !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
      !['127.0.0.1', '[::1]', 'localhost'].includes(new URL(origin).hostname) ||
      req.headers.origin !== origin) return send(403);
  if (req.method !== 'POST') return send(405);
  if (req.headers['content-type'] !== 'application/json') return send(415);

  let input;
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      if ((size += chunk.length) > 256) { req.resume(); return send(413); }
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    input = JSON.parse(text);
    if (!input || JSON.stringify(input) !== text) return send(400);
  } catch { return send(400); }
  if (peer.signal.aborted) return send(403);
  try {
    const path = location(scope.profileContext);
    const count = Object.keys(input).length;
    if (input.action === 'read' && count === 1) return send(200, state(scope, key, path));
    if (scope.settings.writable !== true) return send(403);
    if (typeof input.token !== 'string' || !/^[a-f0-9]{64}$/.test(input.token) ||
        !(input.action === 'clear' && count === 2 ||
          input.action === 'save' && count === 3 && panels.some(p => p.id === input.id))) return send(400);
    return change(scope, key, path, input, send);
  } catch { return send(503); }
}

export const inject = [];
export function apply(ctx) {
  ctx.inject(['webServer', 'profileContext', 'clientModules', 'settings'], scope => {
    const key = randomBytes(32);
    scope.effect(() => scope.webServer.register({
      kind: 'exact', path: '/tobkiri/start-screen', auth: 'required',
      handler: (req, res, peer) => handle(scope, key, req, res, peer),
    }), 'tobkiri-start-screen.route');
  });
}
