// Imported first by the standalone CLI and test processes. Permit no subprocess or socket.
import childProcess from 'node:child_process';
import fs from 'node:fs';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { Socket, Server } from 'node:net';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

function blocked() {
  process.exitCode = 94;
  process.stderr.write('Blocked I/O.\n');
  throw Error('blocked');
}
for (const op of ['spawn', 'exec', 'execFile', 'spawnSync', 'execSync', 'execFileSync', 'fork']) childProcess[op] = blocked;
Socket.prototype.connect = Server.prototype.listen = globalThis.fetch = blocked;
{
  for (const api of [fs, promises]) for (const op of ['open', 'openSync', 'readFile', 'readFileSync', 'createReadStream']) {
    const original = api[op];
    if (!original) continue;
    api[op] = function (path, ...args) {
      const name = path instanceof URL ? fileURLToPath(path) : path;
      if (typeof name === 'string' && ['.env', '.credentials.yaml'].includes(basename(name))) blocked();
      return original.apply(this, [path, ...args]);
    };
  }
}
syncBuiltinESMExports();
