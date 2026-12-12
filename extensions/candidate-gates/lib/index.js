import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { z } from 'zod';
import { store, valid } from './store.js';
import contract from './client.cjs';

const domain = defineDomain({
  name: 'tobkiri_candidate_gates', version: 1, layout: 'per-record',
  tables: { candidates: domainTable(z.custom(valid)) },
});

class CandidateGates extends TypertRemoteService {
  constructor(ctx, records) {
    super(ctx, 'tobkiriCandidateGates');
    this.records = records;
  }
  list(sessionId) { return this.records.list(this.ctx, sessionId); }
  read(sessionId, id) { return this.records.read(this.ctx, sessionId, id); }
  create(sessionId, plan, body, expires) { return this.records.create(this.ctx, sessionId, plan, body, expires); }
  record(sessionId, cursor, action, expires) {
    return this.records.record(this.ctx, sessionId, cursor, action, expires);
  }
}

export const inject = ['typert', 'storageDomain', 'workspaceRegistry', 'remoteAccess'];
export async function apply(ctx) {
  let handle;
  try {
    handle = await ctx.storageDomain.open(domain);
  } catch {
    ctx.logger.warn('Candidate records unavailable. Existing data has not been replaced.');
    return;
  }
  const records = store(handle.table('candidates'));
  ctx.effect(() => async () => {
    await records.settled();
    await handle.close();
  }, 'manual candidate gates');
  new CandidateGates(ctx, records);
  ctx.typert.register({
    package: contract.wire.package, face: 'host', invocations: contract.wire.descriptors,
    schemas: [], model: { services: [], events: [], objects: [] },
  });
}
