import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { defineDomain } from '@deepseek-ai/dsh-storage-domain';
import { z } from 'zod';
import { projectPins } from './store.js';
import wire from './client.cjs';

const id = z.string().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/);
const schema = z.strictObject({
  revision: z.number().int().nonnegative(),
  pairs: z.array(z.tuple([id, id])).max(1024).refine(pairs =>
    new Set(pairs.map(pair => JSON.stringify(pair))).size === pairs.length),
});
const spec = defineDomain({
  name: 'tobkiri_project_pins', version: 1, tables: {},
  global: { schema, initial: { revision: 0, pairs: [] } },
});

class ProjectPins extends TypertRemoteService {
  constructor(ctx, store) {
    super(ctx, 'tobkiriProjectPins');
    this.store = store;
  }
  read(workspaceId) {
    return this.store.read(this.ctx, workspaceId);
  }
  change(workspaceId, sessionId, pinned, revision) {
    return this.store.change(this.ctx, workspaceId, sessionId, pinned, revision);
  }
}

export const inject = ['typert', 'storageDomain', 'workspaceRegistry', 'remoteAccess'];

export async function apply(ctx) {
  // A broken local pin document must not block DSH or overwrite old pins.
  let domain;
  try {
    domain = await ctx.storageDomain.open(spec);
  } catch {
    ctx.logger.warn('Project pins unavailable. Check the local storage domain and restart.');
  }
  const unavailable = () => { throw Error('Project pins unavailable'); };
  const store = domain ? projectPins(domain.global) : { read: unavailable, change: unavailable };
  if (domain) {
    ctx.effect(() => async () => {
      await store.settled();
      await domain.close();
    }, 'tobkiri project pins: storage');
  }
  new ProjectPins(ctx, store);
  ctx.typert.register({
    package: wire.package, face: 'host', schemas: [], invocations: wire.descriptors,
    model: { services: [], events: [], objects: [] },
  });
}
