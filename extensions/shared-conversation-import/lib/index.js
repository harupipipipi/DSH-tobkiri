import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session';
import { validateSessionLog } from '@deepseek-ai/dsh-session-store';
import { importer, policy } from './import.js';
import contract from './client.cjs';

class SharedImport extends TypertRemoteService {
  constructor(ctx) {
    super(ctx, 'tobkiriSharedImport');
    this.createCopy = importer({ version: SESSION_FORMAT_VERSION, validate: validateSessionLog });
  }
  policy(workspaceId) {
    return policy(this.ctx, workspaceId);
  }
  copy(workspaceId, plan, confirmation, requestId, expected) {
    return this.createCopy(this.ctx, workspaceId, plan, confirmation, requestId, expected);
  }
}

export const inject = ['typert', 'workspaceRegistry', 'remoteAccess', 'sessionData', 'sessionPersistence', 'agents',
  'permissionPresets', 'shell', 'approval'];

export function apply(ctx) {
  new SharedImport(ctx);
  ctx.typert.register({
    package: contract.wire.package, face: 'host', invocations: contract.wire.descriptors,
    schemas: [], model: { services: [], events: [], objects: [] },
  });
}
