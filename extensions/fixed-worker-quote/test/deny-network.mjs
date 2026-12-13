// Preload for the offline tests. Even loopback is not a transport here.
import net from 'node:net'
import dgram from 'node:dgram'
import { syncBuiltinESMExports } from 'node:module'

let attempts = 0
function deny() {
  attempts++
  throw Error('Offline test: networking disabled')
}
net.Socket.prototype.connect = deny
net.Server.prototype.listen = deny
dgram.createSocket = deny
globalThis.fetch = deny
globalThis.WebSocket = class { constructor() { deny() } }
syncBuiltinESMExports()
process.once('exit', () => {
  if (attempts) process.exitCode = 1
  console.log('offline guard: network attempts = ' + attempts)
})
