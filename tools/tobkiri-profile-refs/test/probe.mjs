// Synthetic equality checks stay in the trusted process. Never include
// child output, file contents, exception details or equality operands in TAP.
import { readFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot, loadLayeredEnv } from '@deepseek-ai/dsh-app-boot';
import { credentialRefConfigured, resolveCredentialRef } from '@deepseek-ai/dsh-credentials';
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local';
import { DSH_LAUNCH_ENVIRONMENT_KEY } from '@deepseek-ai/dsh-launch-environment';
import { prepare, ReadOnlyProfileStore, requireScope } from '../lib/binding.mjs';
import { select } from '../lib/profile.mjs';
import { runProfile } from '../lib/run.mjs';

const assert = yes => { if (!yes) throw Error(); };
const rejected = f => f().then(() => false, () => true);
const root = fileURLToPath(new URL('../lib/root.yml', import.meta.url));

async function probe(action, alias, scope) {
  assert(dirname(process.cwd()) === tmpdir() && /^tobkiri-refs-[A-Za-z0-9]{6}$/.test(basename(process.cwd())));
  assert(process.env.HOME === process.cwd() && process.env.DSH_HOME === join(process.cwd(), '.tobkiri-profile-host'));
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const spec = select(alias, scope);
  const ref = spec.ref;
  if (action === 'consumer') {
    let visited = 0, service;
    const status = await runProfile(alias, scope, async (ctx, approved) => {
      visited++;
      service = ctx.credentials;
      assert(await rejected(() => service.resolve('UNAPPROVED_LOCAL_KEY')));
      assert(approved === ref);
      const info = await ctx.credentials.describe(ref);
      assert(info.configured && !info.writable && !('masked' in info));
      assert(await credentialRefConfigured(ctx, ref));
      assert((await resolveCredentialRef(ctx, ref)) === input.expected);
      assert((await ctx.credentials.resolve(ref)).source === 'file');
      assert((await ctx.credentials.listRecords()).length === 0);
      assert(await rejected(() => ctx.credentials.set(ref, input.decoy)));
      assert(await rejected(() => ctx.credentials.unset(ref)));
      assert(await rejected(() => ctx.credentials.modifyRecord('other/test', () => {})));
      return input.expected; // the wrapper must discard a consumer return value
    });
    assert(JSON.stringify(status) === JSON.stringify({ configured: input.expected !== null }));
    assert(visited === Number(status.configured));
    if (service) assert(await rejected(() => service.resolve(ref)));
    return;
  }
  if (action === 'lost-during-use') {
    let prevented = false;
    assert(await rejected(() => runProfile(alias, scope, async ctx => {
      renameSync(spec.path, spec.path + '.missing');
      prevented = await rejected(() => resolveCredentialRef(ctx, ref));
    })));
    assert(prevented);
    return;
  }
  if (action === 'consumer-error') {
    await runProfile(alias, scope, () => { throw Error(input.expected); }).then(
      () => assert(false),
      error => assert(error.message === 'profile reference unavailable' && error.cause === undefined),
    );
    return;
  }
  const ctx = await boot('test-profile-ref', root, [], async host => {
    if (action === 'control') {
      // Verify that an ordinary snapshot would supply the synthetic fallback.
      host.provide(DSH_LAUNCH_ENVIRONMENT_KEY, loadLayeredEnv('test-profile-ref'));
      if (input.layer === 'file') await host.plugin(LocalCredentialProvider, {
        path: join(spec.profileContext.home, '.credentials.yaml'), watch: false,
      });
      return;
    }
    prepare(host, spec);
    if (action === 'missing-service') return;
    await host.plugin(action === 'seed' ? LocalCredentialProvider : ReadOnlyProfileStore,
      { path: spec.path, watch: false });
  });
  try {
    switch (action) {
      case 'control': {
        if (input.layer !== 'file') {
          assert(ctx.get(DSH_LAUNCH_ENVIRONMENT_KEY).get(ref)?.source === input.layer);
          assert((await resolveCredentialRef(ctx, ref)) === input.expected);
          await ctx.plugin(LocalCredentialProvider, { path: spec.path, watch: false });
        }
        assert((await resolveCredentialRef(ctx, ref)) === input.expected);
        assert(await rejected(() => requireScope(ctx, spec)));
        break;
      }
      case 'seed':
        // Test-only writer: no fixture can edit a populated or shared store.
        assert(!spec.configured && /^synthetic-[a-f0-9-]{36}$/.test(input.expected));
        await ctx.credentials.set(ref, input.expected);
        break;
      case 'missing-service':
        assert(!ctx.get('credentials'));
        assert(await rejected(() => requireScope(ctx, spec)));
        assert((await resolveCredentialRef(ctx, ref)) === undefined);
        assert(!(await credentialRefConfigured(ctx, ref)));
        break;
      case 'empty':
        assert(!(await requireScope(ctx, spec)).configured);
        assert((await resolveCredentialRef(ctx, ref)) === undefined);
        assert(!(await credentialRefConfigured(ctx, ref)));
        break;
      default: assert(false);
    }
  } finally { await ctx.fiber.dispose(); }
}

try {
  await probe(...process.argv.slice(2));
  console.log('OK');
} catch {
  process.exitCode = 1;
}
