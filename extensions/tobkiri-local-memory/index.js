import { memoryStore } from './src/store.js'

const local = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

async function handle(server, store, req, res, peer) {
  function reply(code, body = {}) {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
    res.end(JSON.stringify(body))
  }
  if (peer?.principal?.kind !== 'owner' || peer.signal.aborted ||
    !local.has(req.socket.remoteAddress) || !req.headers.origin ||
    req.headers.origin !== server.getOrigin()) return reply(403)
  if (req.method !== 'POST') return reply(405)
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(415)
  let input
  try {
    const chunks = []
    let size = 0
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length
      if (size > 28 * 1024) {
        req.resume()
        return reply(413)
      }
      chunks.push(chunk)
    }
    input = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    return reply(400)
  }
  if (peer.signal.aborted) return reply(403)
  try {
    return reply(...store(input))
  } catch {
    return reply(503, { error: 'unavailable' })
  }
}

export const inject = []
export function apply(ctx) {
  ctx.inject(['webServer', 'profileContext'], scope => {
    const store = memoryStore(scope.profileContext)
    scope.effect(() => scope.webServer.register({
      kind: 'exact', path: '/tobkiri/local-memory', auth: 'required',
      handler: (req, res, peer) => handle(scope.webServer, store, req, res, peer),
    }), 'tobkiri-local-memory.route')
  })
}
