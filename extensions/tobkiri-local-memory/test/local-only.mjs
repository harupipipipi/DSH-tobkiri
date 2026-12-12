// Only loaded by the isolated CLI in test/web.mjs. Default-deny IP sockets and fetch.
import { Server, Socket } from 'node:net'
import { appendFileSync } from 'node:fs'

function local(host) {
  if (['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) return
  appendFileSync(process.env.GUARD_LOG, 'rejected\n')
  throw new Error('Only loopback is available in this test')
}
for (const [kind, method] of [[Socket, 'connect'], [Server, 'listen']]) {
  const original = kind.prototype[method]
  kind.prototype[method] = function (...args) {
    const [options, host] = Array.isArray(args[0]) ? args[0] : args
    local(typeof options === 'number' ? host : options?.host)
    return original.apply(this, args)
  }
}
const request = globalThis.fetch
globalThis.fetch = (input, ...args) => {
  local(new URL(input?.url ?? input).hostname)
  return request(input, ...args)
}
