import { labels, reason } from './router.js'

const local = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

export function ownerRoute(server, owner) {
  return {
    path: '/tobkiri/search-providers', kind: 'exact', auth: 'required',
    async handler(req, res, peer) {
      function send(status, value) {
        if (res.destroyed) return
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
        res.end(JSON.stringify(value))
      }
      if (!peer?.id || peer.principal?.kind !== 'owner' || !peer.signal || peer.signal.aborted ||
          !local.has(req.socket.remoteAddress) || !req.headers.origin || req.headers.origin !== server.getOrigin() ||
          req.method !== 'POST' || req.headers['content-type'] !== 'application/json') {
        return send(403, { error: labels.denied })
      }
      const disconnect = new AbortController()
      res.once('close', () => disconnect.abort())
      const signal = AbortSignal.any([peer.signal, disconnect.signal])
      try {
        let size = 0
        const chunks = []
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          size += chunk.length
          if (size > 4096) { req.resume(); return send(413, { error: labels.failed }) }
          chunks.push(chunk)
        }
        const raw = new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks))
        send(200, await owner(JSON.parse(raw), peer.id, signal))
      } catch (error) {
        send(422, { error: labels[reason(error)] })
      }
    },
  }
}
