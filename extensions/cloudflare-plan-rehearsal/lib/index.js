import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { z } from 'zod';
import contract from './client.cjs';
import { rehearsal, validJournal, validFixture } from './rehearsal.js';

const domain = defineDomain({
  name: 'tobkiri_cloudflare_rehearsal', version: 1, layout: 'per-record',
  tables: { journals: domainTable(z.custom(validJournal)), fixtures: domainTable(z.custom(validFixture)) },
});
class RehearsalService extends TypertRemoteService {
  constructor(ctx, engine) {
    super(ctx, 'tobkiriCloudflareRehearsal');
    this.engine = engine;
  }
  review(input) { return this.engine.review(this.ctx, input); }
}
export const inject = ['typert', 'storageDomain', 'remoteAccess'];
export async function apply(ctx) {
  let handle;
  try { handle = await ctx.storageDomain.open(domain); }
  catch {
    ctx.logger.warn('Rehearsal unavailable. Existing local data was not replaced.');
    return;
  }
  const engine = rehearsal(handle.table('journals'), handle.table('fixtures'));
  ctx.effect(() => async () => {
    await engine.close();
    await handle.close();
  }, 'local Worker rehearsal');
  new RehearsalService(ctx, engine);
  ctx.typert.register({
    package: contract.wire.package, face: 'host', invocations: contract.wire.descriptors,
    schemas: [], model: { services: [], events: [], objects: [] },
  });
}
