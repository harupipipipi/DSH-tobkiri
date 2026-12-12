import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { z } from 'zod';
import { broker, validBook, validMarker } from './custody.js';

const local = ['127.0.0.1', '::1'];
const route = '/tobkiri/store-custody/';
async function handle(ctx, broker, actor, path, req, res, peer) {
  const send = (status, value = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
  };
  const origin = ctx.webServer.getOrigin();
  if (peer?.principal?.kind !== 'owner' || peer.signal?.aborted !== false
    || ![...local, '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
    || req.headers.origin !== origin || req.url !== path) return send(403);
  if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json') return send(400);
  let input;
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      if ((size += chunk.length) > 512) { req.resume(); return send(413); }
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    input = JSON.parse(text);
    if (!input || JSON.stringify(input) !== text) return send(400);
  } catch { return send(400); }
  const result = await broker.request(actor, input, peer, () => ctx.settings.writable === true);
  if (peer.signal.aborted) return send(403);
  const status = { denied: 403, private: 403, readonly: 403, invalid: 400,
    unknown: 503, missing: 503, unavailable: 503 }[result.error] ?? 409;
  return send(result.error ? status : 200, result);
}

export const inject = ['profileContext', 'storageDomain', 'webServer', 'settings'];
export function apply(ctx) {
  const { name: profile, dir, home } = ctx.profileContext;
  if (!local.includes(ctx.webServer.host) || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/.test(profile)
    || dir !== join(home, 'profiles', profile)) return;
  // The base JSON backend uses a shared DSH home. Partition even the
  // opened unit names by host identity, never by a browser parameter.
  const scope = createHash('sha256').update(JSON.stringify([profile, dir])).digest('hex');
  const spec = (name, validate) => defineDomain({
    name: 'tobkiri_custody_' + name + '_' + scope, version: 1, layout: 'single',
    tables: { records: domainTable(z.custom(row => validate(scope, row))) },
  });
  let marker, data;
  const handler = broker({ profile, scope, open: async () => {
    marker ??= await ctx.storageDomain.open(spec('marker', validMarker));
    data ??= await ctx.storageDomain.open(spec('book', validBook));
    return { marker: marker.table('records'), data: data.table('records') };
  } });
  ctx.effect(() => async () => {
    await handler.close();
    await Promise.all([marker?.close(), data?.close()]);
  }, 'store-custody: close');
  ctx.provide('tobkiriStoreCustody', { mount: handler.mount });
  // These are separate owner-operated views, not caller authentication
  // for arbitrary extensions. An absent or incompatible entry cannot read.
  for (const actor of [null, 'cards', 'grid']) {
    const path = route + (actor ?? 'owner');
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact', path, auth: 'required',
      handler: (req, res, peer) => handle(ctx, handler, actor, path, req, res, peer),
    }), 'store-custody: ' + path);
  }
}
