import { append, LIMIT, list, receipt, revisionOf } from './history.js';

// The client names a preset, never an arbitrary namespace, key, value or
// profile. A font preset is one ordinary DSH mutation with one revision fence.
function preset(name) {
  const set = (field, value) => ({ op: 'set', path: [field], value });
  if (['light', 'dark', 'system'].includes(name)) {
    return { area: 'palette', ops: [set('preference', name)] };
  }
  if (name !== 'reading' && name !== 'standard') return;
  const [text, code, terminal] = name === 'reading' ? [18, 15, 16] : [14, 11, 13];
  return { area: 'typography', ops: [
    set('fontSize', text), set('codeFontSize', code), set('terminalFontSize', terminal),
  ] };
}

// settings/document-updated can also mean discovery, unload or a schema
// refresh. Only the completed Host call can vouch for our own operation.
async function applyPreset(controller, { area, ops }, expected) {
  let outcome = 'unknown';
  let revision = null;
  try {
    const view = await controller.mutate('ui-theme', ops, expected);
    const actual = revisionOf(view?.revision);
    if (view?.ns === 'ui-theme' && actual !== null && actual >= expected) {
      outcome = actual === expected ? 'unchanged' : 'committed';
      revision = actual;
    }
  } catch (error) {
    if (error?.isDSHRemoteError === true && error.details?.ns === 'ui-theme') {
      if (error.code === 'settings/conflict') {
        outcome = 'conflict';
        revision = revisionOf(error.details.actual);
      } else if (error.code === 'settings/rejected') {
        outcome = 'rejected'; // This error supplies no confirmed revision.
      }
    }
  }
  return receipt({ time: Date.now(), area, outcome, revision });
}

async function handle(scope, req, res, peer) {
  const send = (code, data = {}) => {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  const origin = scope.webServer.getOrigin();
  if (peer?.principal?.kind !== 'owner' || peer.signal.aborted ||
      !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(origin).hostname) ||
      req.headers.origin !== origin) return send(403);
  if (req.method !== 'POST') return send(405);
  if (req.headers['content-type'] !== 'application/json') return send(415);
  let input;
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > 256) {
        req.resume();
        return send(413);
      }
      chunks.push(chunk);
    }
    input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return send(400);
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return send(400);
  if (peer.signal.aborted) return send(403);
  const dir = scope.profileContext.dir;
  const count = Object.keys(input).length;
  if (input.action === 'list' && count === 1) {
    try {
      return send(200, { limit: LIMIT, entries: list(dir) });
    } catch {
      return send(503);
    }
  }
  const selection = preset(input.action);
  if (!selection || count !== 2 || revisionOf(input.revision) === null) return send(400);
  const event = await applyPreset(scope.settingsController, selection, input.revision);
  // The receipt is downstream of the Host transaction. A disk error is
  // neither a refused setting nor permission to retry a potentially live edit.
  let recorded = false;
  try {
    append(dir, event);
    recorded = true;
  } catch { /* The client reports the history failure separately. */ }
  return send(200, { event, recorded });
}

export const inject = [];
export function apply(ctx) {
  ctx.inject(['webServer', 'profileContext', 'settingsController'], scope => {
    scope.effect(() => scope.webServer.register({
      kind: 'exact', path: '/tobkiri/config-history', auth: 'required',
      handler: (req, res, peer) => handle(scope, req, res, peer),
    }), 'tobkiri-config-history.route');
  });
}
