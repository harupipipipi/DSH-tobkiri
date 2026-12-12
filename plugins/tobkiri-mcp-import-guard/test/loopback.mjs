// Loaded only in the ephemeral DSH child. Block remote traffic, all synthetic
// MCP targets and the fixture command; never log any arguments or addresses.
import childProcess from 'node:child_process';
import { Socket, Server } from 'node:net';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

function deny() {
  appendFileSync(process.env.GUARD_LOG, 'blocked\n');
  throw Error('Unexpected I/O in offline test');
}
function check(host, port) {
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host) ||
      [46532, 46533, 46534, 46535].includes(Number(port))) deny();
}
const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const [options, host] = Array.isArray(args[0]) ? args[0] : args;
  if (typeof options === 'object') check(options.host, options.port);
  else check(host, options);
  return connect.apply(this, args);
};
const listen = Server.prototype.listen;
Server.prototype.listen = function (...args) {
  check(typeof args[0] === 'object' ? args[0]?.host : args[1]);
  return listen.apply(this, args);
};
const request = globalThis.fetch;
globalThis.fetch = (input, ...args) => {
  const url = new URL(input?.url ?? input);
  check(url.hostname, url.port);
  return request(input, ...args);
};
for (const fn of ['exec', 'execFile', 'spawn', 'spawnSync', 'execSync', 'execFileSync']) {
  const invoke = childProcess[fn];
  childProcess[fn] = function (command, ...args) {
    if (String(command).includes('not-a-real-command-issue86')) deny();
    return invoke.call(this, command, ...args);
  };
}
syncBuiltinESMExports();
