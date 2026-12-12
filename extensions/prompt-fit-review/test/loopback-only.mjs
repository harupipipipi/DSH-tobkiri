// Preloaded only by the disposable DSH child in web.mjs. Test fixture fails
// on non-loopback connection attempts and never records a destination.
import { Socket, Server } from 'node:net'
import { appendFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

function local(host) {
  if (['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) return
  appendFileSync(process.env.GUARD_LOG, 'blocked\n')
  throw new Error('Offline test rejected non-local traffic')
}

const connect = Socket.prototype.connect
Socket.prototype.connect = function (...args) {
  const list = Array.isArray(args[0]) ? args[0] : args
  local(typeof list[0] === 'object' ? list[0]?.host : list[1])
  return connect.apply(this, args)
}

const listen = Server.prototype.listen
Server.prototype.listen = function (...args) {
  local(typeof args[0] === 'object' ? args[0]?.host : args[1])
  return listen.apply(this, args)
}

const request = globalThis.fetch
globalThis.fetch = (input, ...options) => {
  local(new URL(input?.url || input).hostname)
  return request(input, ...options)
}
syncBuiltinESMExports()
