// Loaded only in the isolated DSH smoke-test child.
import { Socket, Server } from 'node:net';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

function local(host) {
  if (['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) return;
  appendFileSync(process.env.DSH_TEST_BLOCKED, 'blocked\n');
  throw Error('Non-loopback connection refused');
}
for (const [prototype, method] of [[Socket.prototype, 'connect'], [Server.prototype, 'listen']]) {
  const original = prototype[method];
  prototype[method] = function (...args) {
    const [options, host] = Array.isArray(args[0]) ? args[0] : args;
    local(typeof options === 'object' ? options?.host : host);
    return original.apply(this, args);
  };
}
const request = globalThis.fetch;
globalThis.fetch = (input, ...args) => {
  local(new URL(input?.url ?? input).hostname);
  return request(input, ...args);
};
syncBuiltinESMExports();
