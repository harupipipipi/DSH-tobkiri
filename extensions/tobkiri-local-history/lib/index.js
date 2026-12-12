import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session';
import { validateSessionLog } from '@deepseek-ai/dsh-session-store';
import contract from './client.cjs';
import { migrate, policy } from './migration.js';

class LocalHistory extends TypertRemoteService {
  constructor(ctx) { super(ctx, 'tobkiriLocalHistory'); }
  policy(workspaceId) { return policy(this.ctx, workspaceId); }
  migrate(workspaceId, plan, expected, consent) {
    return migrate(this.ctx, { version: SESSION_FORMAT_VERSION, validate: validateSessionLog },
      workspaceId, plan, expected, consent);
  }
}

export const inject = ['typert', 'webServer', 'profileContext', 'workspaceRegistry', 'remoteAccess', 'sessionData',
  'sessionPersistence', 'agents', 'attachments', 'permissionPresets', 'shell', 'approval'];

export function apply(ctx) {
  new LocalHistory(ctx);
  ctx.typert.register({
    package: contract.wire.package, face: 'host', invocations: contract.wire.descriptors,
    schemas: [], model: { services: [], events: [], objects: [] },
  });
}
