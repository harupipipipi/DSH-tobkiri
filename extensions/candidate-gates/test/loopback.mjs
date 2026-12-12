// Only preloaded into the test's CLI child, never into the packaged plugin.
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { Server, Socket } from 'node:net';

function check(host) {
  if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) return;
  appendFileSync(process.env.BLOCKED_LOG, 'blocked\n');
  throw Error('Non-loopback traffic disabled in test');
}
for (const [proto, method] of [[Socket.prototype, 'connect'], [Server.prototype, 'listen']]) {
  const original = proto[method];
  proto[method] = function (...args) {
    const [first, second] = Array.isArray(args[0]) ? args[0] : args;
    check(typeof first === 'object' ? first?.host : second);
    return original.apply(this, args);
  };
}
const fetch = globalThis.fetch;
globalThis.fetch = (input, ...args) => {
  check(new URL(input?.url ?? input).hostname);
  return fetch(input, ...args);
};
syncBuiltinESMExports();
