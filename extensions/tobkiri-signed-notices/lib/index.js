import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import contract from './client.cjs';
import { local } from './receipt.js';

export const inject = ['typert', 'webServer', 'connection', 'remoteAccess', 'profileContext', 'workspaceRegistry'];

export function apply(ctx) {
  if (process.platform !== 'linux' || !['127.0.0.1', '::1'].includes(ctx.webServer.host) ||
    ctx.connection.allowsRemoteAuthorities !== false) return;
  class SignedNotices extends TypertRemoteService {
    constructor() { super(ctx, 'tobkiriSignedNotices'); }
    local(scope, request) { return local(this.ctx, scope, request); }
  }
  new SignedNotices();
  ctx.typert.register({ package: contract.wire.package, face: 'host', invocations: contract.wire.descriptors,
    schemas: [], model: { services: [], events: [], objects: [] } });
}
