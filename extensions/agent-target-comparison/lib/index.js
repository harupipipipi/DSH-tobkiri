import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope';
import contract from './client.cjs';
import { createReader } from './compare.js';

class AgentTargetComparison extends TypertRemoteService {
  constructor(ctx) {
    super(ctx, 'tobkiriAgentTargetComparison');
    this.inspect = createReader(agent => scopeParentOf(scopeOf(agent.ctx)));
  }
  read(sessionId, last, target) { return this.inspect(this.ctx, sessionId, last, target); }
}

export const inject = ['typert', 'remoteAccess', 'workspaceRegistry', 'agents', 'sessions',
  'tools', 'agentPresets', 'permissionPresets'];
export function apply(ctx) {
  new AgentTargetComparison(ctx);
  ctx.typert.register({
    package: contract.wire.package, face: 'host', invocations: contract.wire.descriptors,
    schemas: [], model: { services: [], events: [], objects: [] },
  });
}
