import z from '@deepseek-ai/schemastery'
import { actions, check, models, modes, path } from './src/contract.js'
import { createReview } from './src/review.js'

const choice = values => z.union(values.map(value => z.const(value))).default(values[0]).volatile()
export const Config = z.object({
  mode: choice(modes), action: choice([...actions, 'both']), reviewer: choice(models),
})

async function input(request) {
  check(request.headers.get('content-type') === 'application/json'
    && request.headers.get('x-tobkiri-review') === 'draft-v1')
  const chunks = []
  let length = 0
  for await (const bytes of request.body) {
    length += bytes.byteLength
    check(length <= 65536)
    chunks.push(bytes)
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
}

export function apply(ctx) {
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
  // Exact Connection routes are owner-only on the supported DSH Host.
  // No new network listener, model-facing tool, or policy/approval override.
  ctx.inject(['connection', 'settings', 'llm', 'deepseekAuth'], child => {
    const review = createReview(child)
    child.effect(() => review.dispose)
    child.connection.fetch.register({
      path, methods: ['POST'], requestBody: 'streaming',
      async fetch(request) {
        const headers = { 'cache-control': 'no-store' }
        try {
          const result = await review.handle(await input(request), request.signal)
          return Response.json(result, { headers })
        } catch {
          // Never echo input, provider diagnostics or an exception into the page.
          return Response.json({ error: 'unavailable' }, { status: 409, headers })
        }
      },
    })
  })
}
