// The DSH loader reads only this disposable profile. No existing HOME,
// installed profile, Host access token or running gateway is needed.
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { boot, initProfile, readProfilePatches } from '@deepseek-ai/dsh-app-boot';
import ConfigEditor from '@deepseek-ai/dsh-config-editor';
import Settings from '@deepseek-ai/dsh-settings';
import SessionStore from '@deepseek-ai/dsh-session-store';
import PersistedData from '@deepseek-ai/dsh-session-data-persisted';
import Registry from '@deepseek-ai/dsh-session-projection';

export async function withPins(test) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'dsh-icon-profile-')));
  const dir = join(home, 'profiles', 'test');
  const bundle = join(dir, 'node_modules', 'topic-test-base');
  const packageName = 'dsh-tobkiri-topic-icons';
  const startedBundles = ['topic-test-base', packageName];
  const profile = {
    name: 'test', home, dir, startedBundles, patchPath: join(dir, 'cordis.patch.yml'),
    installAnchor: join(home, 'package.json'), cwd: home, overlayPaths: [], telemetryDisabledEnv: true,
  };
  const open = () => boot('test', join(dir, 'cordis.yml'), readProfilePatches('test', profile), ctx => {
    ctx.provide('profileContext', profile);
    ctx.provide('appReady', { onReady: cb => { cb(); return () => {}; } });
    Object.assign(ctx.loader.builtins, { ConfigEditor, Settings, SessionStore, PersistedData, Registry });
  });
  let ctx;
  try {
    initProfile(dir, startedBundles);
    await mkdir(bundle, { recursive: true });
    await writeFile(profile.installAnchor, '{"name":"topic-test-install"}');
    await writeFile(join(dir, 'cordis.yml'), '[]\n');
    await writeFile(join(bundle, 'package.json'), JSON.stringify({
      name: 'topic-test-base', version: '1.0.0', dsh: { bundle: { patch: 'cordis.patch.yml' } },
    }));
    await writeFile(join(bundle, 'cordis.patch.yml'), JSON.stringify([{ insert:
      ['ConfigEditor', 'Settings', 'SessionStore', 'PersistedData', 'Registry'].map(key =>
        ({ id: key.toLowerCase(), name: 'cordis:' + key })),
    }]));
    await symlink(fileURLToPath(new URL('..', import.meta.url)), join(dir, 'node_modules', packageName), 'junction');
    ctx = await open();
    const ns = 'tobkiri-topic-icons';
    await test({
      snapshot: () => ctx.settings.describe({ redactSecrets: true }).find(item => item.ns === ns),
      mutate: (ops, revision) => ctx.settings.mutate(ns, ops, revision),
      restart: async () => { await ctx.fiber.dispose(); ctx = await open(); },
    });
  } finally {
    try { await ctx?.fiber.dispose(); }
    finally { await rm(home, { recursive: true, force: true }); }
  }
}
