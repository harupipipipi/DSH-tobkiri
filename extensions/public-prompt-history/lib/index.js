import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import contract from './client.cjs';
import { scopeOf } from './scope.js';

class PublicPromptHistory extends TypertRemoteService {
  constructor(ctx) { super(ctx, 'tobkiriPublicPromptHistory'); }
  scope(sessionId) { return scopeOf(this.ctx, sessionId); }
}
export const inject = ['typert', 'remoteAccess', 'workspaceRegistry', 'sessions', 'profileContext'];
export function apply(ctx) {
  new PublicPromptHistory(ctx);
  ctx.typert.register({
    package: contract.wire.package, face: 'host', invocations: contract.wire.descriptors,
    schemas: [], model: { services: [], events: [], objects: [] },
  });
}
