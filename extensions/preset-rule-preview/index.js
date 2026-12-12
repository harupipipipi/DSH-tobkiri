// This plugin owns one ordinary, revisioned DSH profile setting. Its contents
// are never handed to an Agent, policy provider, loader or command handler.
import z from '@deepseek-ai/schemastery'

export const Config = z.object({
  journal: z.string().max(196608).pattern(/^[0-9a-f]*$/).default('').volatile(),
})

export function apply(ctx) {
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
}
