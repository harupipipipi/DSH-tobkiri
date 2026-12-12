// Test bootstrap only. Fail even if the caller catches an attempted operation.
import { writeSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import childProcess from 'node:child_process'
import dgram from 'node:dgram'

function deny() {
  writeSync(2, 'Unexpected network or subprocess in offline test\n')
  process.exit(91)
}
globalThis.fetch = deny
net.Socket.prototype.connect = net.Server.prototype.listen = deny
dgram.createSocket = deny
for (const key of ['spawn', 'spawnSync', 'exec', 'execFile', 'execSync', 'execFileSync', 'fork']) childProcess[key] = deny
syncBuiltinESMExports()
