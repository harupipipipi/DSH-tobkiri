// Imported only in the disposable children. Permit no subprocess or socket.
// The separate positive control is the sole reader of the synthetic .env files.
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
if (!(process.argv[1].endsWith('/probe.mjs') && process.argv[2] === 'control')) {
  for (const api of [fs, promises]) for (const op of ['open', 'openSync', 'readFile', 'readFileSync', 'createReadStream']) {
    const original = api[op];
    if (!original) continue;
    api[op] = function (path, ...args) {
      const name = path instanceof URL ? fileURLToPath(path) : path;
      if (typeof name === 'string' && process.env.NO_PROFILE_DOCUMENT && basename(name).startsWith('.local-ref-')) blocked();
      if (typeof name === 'string' && ['.env', '.credentials.yaml'].includes(basename(name))) blocked();
      return original.apply(this, [path, ...args]);
    };
  }
}
syncBuiltinESMExports();
