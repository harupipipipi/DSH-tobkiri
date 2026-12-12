import z from '@deepseek-ai/schemastery'

export const name = 'tobkiri-key-budget-notes'

// Only the reference and two optional numbers enter this profile's settings.
// No credential input, value, masked preview, usage counter or billing hook.
export const Config = z.object({
  notes: z.array(z.object({
    ref: z.string().pattern(/^[A-Za-z_][A-Za-z0-9_]*$/).required(),
    monthly_budget_usd: z.number().min(0.01).step(0.01).max(999999999.99),
    monthly_request_limit: z.natural().min(1).max(Number.MAX_SAFE_INTEGER),
  })).max(1024).default([]).volatile(),
})

export function apply(ctx) {
  ctx.inject(['settings', 'credentials'], scope => {
    scope.effect(() => scope.settings.configure({ auto: false }, ctx.fiber))
    let disposed = false
    let running = false
    let dirty = false

    // Same reference and source=file means a replacement retains the note.
    // Only confirmed disappearance or a fallback to env clears it. Never
    // interpret a failed description as a deleted key.
    async function reconcile() {
      const view = scope.settings.describe({ redactSecrets: true }).find(entry => entry.ns === name)
      if (!view?.value.notes?.length) return
      const ops = []
      for (let i = view.value.notes.length - 1; i >= 0; i--) {
        if (disposed) return
        const { ref } = view.value.notes[i]
        let info
        try { info = await scope.credentials.describe(ref) } catch { continue }
        if (info?.configured === false || info?.source === 'env') {
          ops.push({ op: 'unset', path: ['notes', String(i)] })
        }
      }
      // Descending indices plus the revision prevent deletion of a different
      // key if a user edited the array while the descriptions were pending.
      if (!disposed && ops.length) await scope.settings.mutate(name, ops, view.revision)
    }

    async function schedule() {
      dirty = true
      if (running) return
      running = true
      while (dirty && !disposed) {
        dirty = false
        // A settings conflict or read-only profile is not permission to retry
        // unconditionally. A later committed invalidation schedules a fresh read.
        try { await reconcile() } catch { /* Never log provider diagnostics. */ }
      }
      running = false
    }

    scope.on('credentials/reference-updated', schedule)
    scope.on('settings/document-updated', ns => { if (ns === name) void schedule() })
    scope.effect(() => {
      const startup = setImmediate(schedule)
      return () => { disposed = true; clearImmediate(startup) }
    })
  })
}
