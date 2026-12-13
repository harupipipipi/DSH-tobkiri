// Preloaded only by the test Host. Reject attempts to leave the fixture.
import net from 'node:net'

const local = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const [options, address] = Array.isArray(args[0]) ? args[0] : args
  const host = typeof options === 'object' ? options.host : address
  if (!local.has(host)) throw Error('Non-loopback connection disabled in test')
  return connect.apply(this, args)
}
const fetch = globalThis.fetch
globalThis.fetch = async (resource, ...args) => {
  if (!local.has(new URL(resource?.url ?? String(resource)).hostname)) throw Error('Outbound request disabled')
  return fetch(resource, ...args)
}
