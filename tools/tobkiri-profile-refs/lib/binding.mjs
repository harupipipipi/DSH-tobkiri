import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local';
import { createLaunchEnvironmentSnapshot, DSH_LAUNCH_ENVIRONMENT_KEY } from '@deepseek-ai/dsh-launch-environment';

const deny = () => { throw Error('profile reference unavailable'); };

// Each run gets a fresh root context. This must happen BEFORE the credential
// service mounts: DSH helpers otherwise consult the environment in its absence.
export function prepare(ctx, spec) {
  if (ctx.get(DSH_LAUNCH_ENVIRONMENT_KEY) || ctx.get('credentials') || ctx.get('profileContext')) deny();
  ctx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, Object.freeze(createLaunchEnvironmentSnapshot([])));
  ctx.provide('profileContext', Object.freeze(spec.profileContext));
}

// Keep the official resolver and document format. No masked value, record
// operations, edits, watcher, ambient layer, or caller-chosen path.
export class ReadOnlyProfileStore extends LocalCredentialProvider {
  async describe(ref) {
    const info = await super.describe(ref);
    if (info.configured && info.source !== 'file') deny();
    return { configured: info.configured, writable: false };
  }
  async set() { deny(); }
  async unset() { deny(); }
  async modifyRecord() { deny(); }
  async deleteRecord() { deny(); }
  async describeRecord() { return { configured: false, writable: false }; }
}

// Limit the standard credential service methods to the exact reference and
// lifetime of this run. No additional RPC or raw-value function is exported.
export function scopedStore(spec, revalidate) {
  return class extends ReadOnlyProfileStore {
    async resolve(ref) {
      if (ref !== spec.ref || !revalidate()) deny();
      return super.resolve(ref);
    }
    async describe(ref) {
      if (ref !== spec.ref || !revalidate()) deny();
      return super.describe(ref);
    }
  };
}

export async function requireScope(ctx, spec) {
  const store = ctx.get('credentials');
  const active = ctx.get('profileContext');
  const env = ctx.get(DSH_LAUNCH_ENVIRONMENT_KEY);
  if (!(store instanceof ReadOnlyProfileStore) || !env || env.get(spec.ref) !== undefined
    || active?.dir !== spec.profileContext.dir || active.name !== spec.profileContext.name
    || store.config.path !== spec.path || store.config.watch !== false) deny();
  const info = await store.describe(spec.ref);
  if (info.configured !== spec.configured || info.writable !== false || 'masked' in info) deny();
  return { configured: info.configured };
}
