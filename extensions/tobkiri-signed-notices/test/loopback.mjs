// Loaded only in the temporary DSH child process. Log no URLs or headers.
import { Socket, Server } from 'node:net'
import { appendFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

function check(host) {
  if (['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) return
  appendFileSync(process.env.GUARD_LOG, 'blocked\n')
  throw new Error('Non-loopback request blocked')
}

const connect = Socket.prototype.connect
Socket.prototype.connect = function (...args) {
  const [options, host] = Array.isArray(args[0]) ? args[0] : args
  check(typeof options === 'object' ? options?.host : host)
  return connect.apply(this, args)
}
const listen = Server.prototype.listen
Server.prototype.listen = function (...args) {
  check(typeof args[0] === 'object' ? args[0]?.host : args[1])
  return listen.apply(this, args)
}
const request = globalThis.fetch
globalThis.fetch = (input, ...args) => {
  check(new URL(input?.url ?? input).hostname)
  return request(input, ...args)
}
syncBuiltinESMExports()

// Only the test child CLI sees this guard. The UI under test cannot execute
// an external command, even if an unrelated optional plugin requests a process.
import childProcess from 'node:child_process'
for (const name of ['spawn', 'exec', 'execFile', 'spawnSync', 'execSync', 'execFileSync', 'fork']) {
  childProcess[name] = () => {
    appendFileSync(process.env.GUARD_LOG + '.child', 'blocked\n')
    throw new Error('External process blocked in fixture')
  }
}
syncBuiltinESMExports()
