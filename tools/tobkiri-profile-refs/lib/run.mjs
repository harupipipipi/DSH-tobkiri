import { fileURLToPath } from 'node:url';
import { boot } from '@deepseek-ai/dsh-app-boot';
import { select } from './profile.mjs';
import { prepare, scopedStore, requireScope } from './binding.mjs';

const root = fileURLToPath(new URL('./root.yml', import.meta.url));

// Host composition API, not RPC. Only application-owned code should run
// here. No module name or callback is accepted from the CLI or a profile.
// A consumer is invoked once, only with a configured reference, and its
// return value never leaves the Host. Never retain this Context or provider.
export async function runProfile(alias, source, consume) {
  let host, active = true;
  try {
    if (consume !== undefined && typeof consume !== 'function') throw Error();
    const spec = select(alias, source);
    const revalidate = () => {
      if (!active) return false;
      try {
        const current = select(alias, source);
        return current.identity === spec.identity && current.path === spec.path && current.stamp === spec.stamp;
      } catch { return false; }
    };
    const Provider = scopedStore(spec, revalidate);
    host = await boot('tobkiri-profile-refs', root, [], async ctx => {
      prepare(ctx, spec);
      await ctx.plugin(Provider, { path: spec.path, watch: false });
    });
    const status = await requireScope(host, spec);
    if (status.configured && consume !== undefined) await consume(host, spec.ref);
    if (!revalidate()) throw Error();
    return status;
  } catch {
    // Neither caller data, provider errors, YAML contents nor stacks escape.
    throw Error('profile reference unavailable');
  } finally { active = false; await host?.fiber.dispose(); }
}
