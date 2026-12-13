import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import contract from './client.cjs';
import { sample } from './sample.js';

class CompactionHandoff extends TypertRemoteService {
  constructor(ctx) { super(ctx, 'tobkiriCompactionHandoff'); }
  read(sessionId, first, last) { return sample(this.ctx, sessionId, first, last); }
}

export const inject = ['typert', 'remoteAccess', 'workspaceRegistry', 'sessions', 'typertGateway'];
export function apply(ctx) {
  new CompactionHandoff(ctx);
  ctx.typert.register({
    package: contract.wire.package, face: 'host', invocations: contract.wire.descriptors,
    schemas: [], model: { services: [], events: [], objects: [] },
  });
}
