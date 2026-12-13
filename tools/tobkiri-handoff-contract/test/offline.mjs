// Imported only in the disposable children. Permit no subprocess or socket.
import { marker } from './fixture.mjs';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { Socket, Server } from 'node:net';
import { basename, join } from 'node:path';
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
// Inspect the temporary files too. Inject a lost/failed rename only for
// this worker's new synthetic target; never redirect an operation elsewhere.
const write = promises.writeFile;
promises.writeFile = function (path, data, ...args) {
  if (Buffer.from(data).includes(marker)) blocked();
  return write.call(this, path, data, ...args);
};
const rename = promises.rename;
promises.rename = async function (from, to) {
  if (to === join(process.cwd(), 'target.yml')) {
    if (process.argv[2] === 'rename-before') throw Error();
    if (process.argv[2] === 'rename-after') {
      await rename(from, to);
      throw Error();
    }
  }
  return rename(from, to);
};
syncBuiltinESMExports();
