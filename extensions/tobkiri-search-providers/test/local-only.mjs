// Loaded only by the temporary CLI in test/web.mjs. Reject non-loopback sockets.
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

// Synthetic transport. Only instrumented POST descriptors are accepted.
// Neither dispatch reaches a socket. Persist only the service letter.
const loopback = globalThis.fetch
globalThis.fetch = async (url, init) => {
  const name = url === 'https://api.search.brave.com/res/v1/web/search' ? 'B'
    : url === 'https://api.tavily.com/search' ? 'T' : null
  if (!name) return loopback(url, init)
  const headers = new Headers(init.headers)
  if (init.method !== 'POST' || init.redirect !== 'error' ||
      (name === 'B' ? headers.get('X-Subscription-Token') !== 'fixture-brave-001'
        : headers.get('Authorization') !== 'Bearer fixture-tavily-001')) {
    appendFileSync(process.env.GUARD_LOG, 'unexpected descriptor\n')
    throw new Error('Unexpected descriptor')
  }
  appendFileSync(process.env.ATTEMPTS, name)
  const body = JSON.parse(init.body)
  const row = { url: 'https://docs.example.org/sample', title: 'Fixture source', content: 'IGNORED_BODY' }
  if (name === 'B') {
    if (body.q === 'Fixture Rate') return Response.json({ error: 'IGNORED_ERROR' }, { status: 429 })
    return Response.json({ web: { results: [row] } })
  }
  return body.query === 'Fixture Compare' ? Response.json({ error: 'IGNORED_ERROR' }, { status: 503 })
    : Response.json({ results: [row] })
}
