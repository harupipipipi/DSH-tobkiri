import { createHash } from 'node:crypto';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { z } from 'zod';
import contract from './client.cjs';
import { service } from './evidence.js';

export const inject = ['typert', 'webServer', 'remoteAccess', 'profileContext',
  'workspaceRegistry', 'sessions', 'storageDomain'];

export function apply(ctx) {
  if (!ctx.profileContext.name || !['127.0.0.1', '::1'].includes(ctx.webServer.host)) return;
  const profile = createHash('sha256').update(ctx.profileContext.name).digest('hex').slice(0, 20);
  const spec = defineDomain({
    name: 'tobkiri_git_links_' + profile, version: 1,
    tables: { references: domainTable(z.custom(contract.validRows)) },
  });
  // Use DSH's validated sidecar facility. No Session mutation, event log,
  // repository/config access, subprocess or forge-service subscription.
  let opening;
  const handle = service(async () => {
    opening ??= ctx.storageDomain.open(spec).catch(error => { opening = undefined; throw error; });
    return (await opening).table('references');
  });
  ctx.effect(() => async () => { await (await opening)?.close(); }, 'tobkiri-git-links: close');
  class References extends TypertRemoteService {
    constructor() { super(ctx, 'conversationGitEvidence'); }
    inspect(scope, request) { return handle(this.ctx, scope, request); }
    link(scope, request) { return handle(this.ctx, scope, request, true); }
  }
  new References();
  ctx.typert.register({ package: contract.wire.package, face: 'host', invocations: contract.wire.descriptors,
    schemas: [], model: { services: [], events: [], objects: [] } });
}
