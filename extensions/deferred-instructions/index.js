import { Conflict, domain, queue } from './src/queue.js'

export const inject = ['connection', 'storageDomain', 'agents', 'sessions', 'workspaceRegistry', 'sandboxPolicy', 'actionCards']

async function read(request) {
  // The bridge uses dsh.internal for request.url and retains original headers.
  const host = request.headers.get('host')
  if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(host)
    || new URL(request.headers.get('origin')).host !== host
    || request.headers.get('content-type') !== 'application/json'
    || request.headers.get('x-tobkiri-checkpoint') !== 'selection-2') throw Error()
  let size = 0
  const chunks = []
  for await (const chunk of request.body) {
    size += chunk.byteLength
    if (size > 16384) throw Error()
    chunks.push(chunk)
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
}

export async function apply(ctx) {
  const store = await ctx.storageDomain.open(domain)
  const service = queue(ctx, store.table('queues'))
  ctx.effect(() => async () => { await service.drain(); await store.close() })
  // The official Connection bridge admits only the owner to exact routes.
  // No listener, Agent tool, Card action handler or prompt service is added.
  ctx.connection.fetch.register({
    path: '/api/tobkiri-checkpoint/queue', methods: ['POST'], requestBody: 'streaming',
    async fetch(request) {
      const headers = { 'cache-control': 'no-store' }
      try {
        const body = await read(request)
        request.signal.throwIfAborted()
        return Response.json(await service.handle(body), { headers })
      } catch (error) {
        return Response.json({ error: error instanceof Conflict ? error.message : 'unavailable' }, { status: 409, headers })
      }
    },
  })
}
