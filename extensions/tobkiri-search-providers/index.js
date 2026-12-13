import { WebError } from '@deepseek-ai/dsh-web'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { Refusal } from './src/adapters.js'
import { labels, reason, router } from './src/router.js'
import { ownerRoute } from './src/http.js'

export const inject = ['web', 'credentials', 'settings', 'profileContext']

export function apply(ctx, config) {
  const lifetime = new AbortController()
  const service = router({
    directory: ctx.profileContext.dir,
    signal: lifetime.signal,
    pin() {
      const selected = ctx.settings.describe({ redactSecrets: true }).filter(row => row.ns === 'web')
      if (selected.length !== 1) return
      return { id: selected[0].value?.searchProvider, revision: selected[0].revision }
    },
    describe: ref => ctx.credentials.describe(credentialRef(ref)),
    resolve: ref => ctx.credentials.resolve(credentialRef(ref)),
  }, config)
  ctx.effect(() => () => lifetime.abort(), 'tobkiri-search-providers.stop')
  ctx.on('credentials/reference-updated', ref => service.changed(ref))
  ctx.on('settings/document-updated', ns => { if (ns === 'web') service.changed() })
  for (const entry of Object.values(service.entries)) {
    ctx.web.registerSearchProvider({
      ...entry,
      async search(request, signal) {
        try { return await entry.search(request, signal) }
        catch (error) {
          const code = reason(error)
          const text = error instanceof Refusal ? error.receipt || '送信開始 0 件 / ' + labels[code]
            : '送信開始数不明 / ' + labels[code]
          throw new WebError(entry.title + ': ' + text, 'TOBKIRI_SEARCH_' + code.toUpperCase())
        }
      },
    })
  }
  ctx.inject(['webServer'], scope => {
    scope.effect(() => scope.webServer.register(ownerRoute(scope.webServer, service.owner)), 'tobkiri-search-providers.review')
  })
}
