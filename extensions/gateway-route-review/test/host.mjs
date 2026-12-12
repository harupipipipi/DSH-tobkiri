// Dedicated synthetic host only. Do not install in a real profile.
import { appendFileSync } from 'node:fs'
import { bases, install, model, offline, router, vercel } from './receiver.mjs'

export const inject = ['commands', 'llm']
export function apply(ctx) {
  if (!process.env.STUB_TRACE || !process.env.GUARD_LOG) throw Error('Synthetic profile only')
  const previous = globalThis.fetch
  const fake = offline(({ gateway, provider, providerOptions, id, redirect }) => {
    if (process.env.STUB_VERCEL === '1') {
      if (gateway !== vercel || id !== model || provider || redirect !== 'error' ||
        JSON.stringify(providerOptions) !== JSON.stringify({ gateway: { only: ['second'] } })) {
        throw Error('Unexpected gateway request')
      }
      appendFileSync(process.env.STUB_TRACE, 'filtered\n')
      // No finalProvider. The intermediate provider is not evidence.
      return [{ providerMetadata: { gateway: { routing: { resolvedProvider: 'second' } } } }]
    }
    if (gateway !== router || id !== model || providerOptions || redirect !== 'error' ||
      JSON.stringify(provider?.order) !== JSON.stringify(['first', 'second/variant/us']) ||
      JSON.stringify(provider?.only) !== JSON.stringify(provider?.order) || provider?.allow_fallbacks !== false) {
      throw Error('Unexpected gateway request')
    }
    appendFileSync(process.env.STUB_TRACE, 'ordered\n')
    return [{ provider: 'Second' }]
  })
  globalThis.fetch = (input, init) =>
    Object.values(bases).some(base => String(input) === base + '/chat/completions')
      ? fake(input, init) : previous(input, init)
  ctx.effect(() => () => { globalThis.fetch = previous })
  install(ctx)
}
