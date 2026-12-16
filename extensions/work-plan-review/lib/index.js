import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import contract from './client.cjs';
import { createReader } from './plan.js';

class WorkPlanReview extends TypertRemoteService {
  constructor(ctx) {
    super(ctx, 'tobkiriWorkPlanReview');
    this.inspect = createReader(ctx);
  }
  read(sessionId, last) { return this.inspect(this.ctx, sessionId, last); }
}

export const inject = ['typert', 'remoteAccess', 'workspaceRegistry', 'agents', 'sessions',
  'goals', 'sessionProjections', 'typertGateway'];
export function apply(ctx) {
  new WorkPlanReview(ctx);
  ctx.typert.register({
    package: contract.wire.package, face: 'host', invocations: contract.wire.descriptors,
    schemas: [], model: { services: [], events: [], objects: [] },
  });
}
