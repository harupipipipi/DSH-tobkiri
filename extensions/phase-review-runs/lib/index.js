import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { z } from 'zod';
import { ledger, valid } from './store.js';
import contract from './client.cjs';

const domain = defineDomain({
  name: 'tobkiri_phase_review_runs', version: 1, layout: 'per-record',
  tables: { runs: domainTable(z.custom(valid)) },
});

class ReviewRuns extends TypertRemoteService {
  constructor(ctx, store) {
    super(ctx, 'tobkiriPhaseReviewRuns');
    this.store = store;
  }
  list(sessionId) { return this.store.list(this.ctx, sessionId); }
  restore(sessionId, id) { return this.store.restore(this.ctx, sessionId, id); }
  begin(sessionId, id, goal, expires) { return this.store.begin(this.ctx, sessionId, id, goal, expires); }
  append(sessionId, id, revision, event, expires) {
    return this.store.append(this.ctx, sessionId, id, revision, event, expires);
  }
}

export const inject = ['typert', 'storageDomain', 'workspaceRegistry', 'remoteAccess'];
export async function apply(ctx) {
  let handle;
  try {
    handle = await ctx.storageDomain.open(domain);
  } catch {
    // Neither reseed a broken store nor take down the ordinary Web UI.
    ctx.logger.warn('Phase review store unavailable. No checkpoints replaced.');
    return;
  }
  const store = ledger(handle.table('runs'));
  ctx.effect(() => async () => {
    await store.settled();
    await handle.close();
  }, 'phase review checkpoints');
  new ReviewRuns(ctx, store);
  ctx.typert.register({
    package: contract.wire.package, face: 'host', invocations: contract.wire.descriptors,
    schemas: [], model: { services: [], events: [], objects: [] },
  });
}
