import { randomBytes } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
const patch = 'cordis.patch.yml';
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const stat = path => lstatSync(path, { throwIfNoEntry: false });

// ConfigEditor can target the shared home override. Fail closed even when
// the home patch looks unrelated. Check metadata only; never parse a file.
function singleProfile({ profileContext: p, configEditor, settings }) {
  if (settings.writable !== true || settings.documentPath !== p.patchPath ||
      p.name !== 'web' || p.overlayPaths?.length !== 0 ||
      p.dir !== join(p.home, 'profiles', 'web') || p.patchPath !== join(p.dir, patch) ||
      configEditor.documentPath !== p.patchPath || stat(join(p.home, patch)) ||
      realpathSync(p.dir) !== join(realpathSync(p.home), 'profiles', 'web')) return false;
  const file = stat(p.patchPath);
  return !file || (file.isFile() && file.nlink === 1);
}

// The client cannot choose a setting name, URL, path, command, extra field,
// secret or activation state. Reconstruct from two bounded integers only.
function approved(input) {
  if (!record(input) || Object.keys(input).length !== 2 ||
      input.approval !== 'add-disabled-loopback-v1' ||
      !Array.isArray(input.targets) || !input.targets.length || input.targets.length > 32) return;
  const urls = new Set();
  for (const item of input.targets) {
    if (!record(item) || Object.keys(item).length !== 2 ||
        ![4, 6].includes(item.family) || !Number.isInteger(item.port) ||
        item.port < 1024 || item.port > 65535) return;
    urls.add('http://' + (item.family === 4 ? '127.0.0.1' : '[::1]') + ':' + item.port + '/mcp');
  }
  if (urls.size === input.targets.length) return [...urls];
}

async function handle(scope, req, res, peer) {
  const send = (code, data = {}) => {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  const origin = scope.webServer.getOrigin();
  if (peer?.principal?.kind !== 'owner' || peer.signal.aborted ||
      !local.includes(req.socket.remoteAddress) || req.headers.origin !== origin ||
      !['127.0.0.1', '[::1]', 'localhost'].includes(new URL(origin).hostname)) return send(403);
  if (req.method !== 'POST') return send(405);
  if (req.headers['content-type'] !== 'application/json') return send(415);
  let urls;
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      if ((size += chunk.length) > 1536) {
        req.resume();
        return send(413);
      }
      chunks.push(chunk);
    }
    urls = approved(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch { return send(400); }
  if (!urls) return send(400);

  try {
    if (!singleProfile(scope)) return send(409);
    const row = scope.configEditor.entries().find(e => e.options.id === 'mcp-manager' &&
      e.options.name === '@deepseek-ai/dsh-mcp-manager');
    if (!row) return send(409);
    const names = urls.map(() => 'mcp_' + randomBytes(14).toString('hex'));
    // The official editor serializes edits, provides a detached map, validates
    // through the active manager and reconciles the normal profile patch.
    // Do not enumerate, copy or inspect any existing server's values.
    await scope.configEditor.edit(row, current => {
      if (peer.signal.aborted || !singleProfile(scope) || Object.hasOwn(current, '__jsExpr')) throw Error('profile unavailable');
      if (!Object.hasOwn(current, 'servers')) current.servers = {};
      const map = current.servers;
      if (!record(map) || Object.hasOwn(map, '__jsExpr')) throw Error('unsupported map');
      for (const [i, name] of names.entries()) {
        if (Object.hasOwn(map, name)) throw Error('name unavailable');
        map[name] = { transport: 'streamable-http', url: urls[i], enabled: false };
      }
      return current;
    });
    return send(200, { names });
  } catch {
    // No exception text in the response, logs or diagnostics; do not retry.
    return send(503);
  }
}

export const inject = [];
export function apply(ctx) {
  ctx.inject(['webServer', 'profileContext', 'configEditor', 'mcpManager', 'settings'], scope => {
    scope.effect(() => scope.webServer.register({
      kind: 'exact', path: '/tobkiri/mcp-import-guard', auth: 'required',
      handler: (req, res, peer) => handle(scope, req, res, peer),
    }), 'tobkiri-mcp-import-guard.route');
  });
}
