import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import contract from './client.cjs';
import { measure } from './measure.js';

class TurnUsageComparison extends TypertRemoteService {
  constructor(ctx) { super(ctx, 'tobkiriTurnUsageComparison'); }
  read(sessionId, first, last, cursor, limits) {
    return measure(this.ctx, sessionId, first, last, cursor, limits);
  }
}

export const inject = ['typert', 'remoteAccess', 'workspaceRegistry', 'sessions'];
export function apply(ctx) {
  new TurnUsageComparison(ctx);
  ctx.typert.register({
    package: contract.wire.package, face: 'host', invocations: contract.wire.descriptors,
    schemas: [], model: { services: [], events: [], objects: [] },
  });
}
