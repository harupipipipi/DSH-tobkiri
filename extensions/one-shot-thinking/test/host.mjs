// Loaded only by web.mjs, never exported from the package.
import { appendFileSync } from 'node:fs'
import { destination, install, model, transport } from './receiver.mjs'
export const inject = ['commands', 'llm']
export function apply(ctx) {
  if (!process.env.STUB_TRACE || !process.env.GUARD_LOG) throw Error('Disposable fixture only')
  const other = globalThis.fetch
  const fake = transport(request => {
    const user = request.messages[0]
    if (request.model !== model || request.messages.length !== 1 || user.role !== 'user' ||
      user.content.length !== 1 || user.content[0].text !== 'Test prompt' || request.tools) {
      throw Error('Unexpected synthetic request')
    }
    appendFileSync(process.env.STUB_TRACE, String(request.thinking_token_budget) + '\n')
  })
  globalThis.fetch = (input, init) => String(input) === destination + '/chat/completions'
    ? fake(input, init) : other(input, init)
  ctx.effect(() => () => { globalThis.fetch = other })
  install(ctx)
}
