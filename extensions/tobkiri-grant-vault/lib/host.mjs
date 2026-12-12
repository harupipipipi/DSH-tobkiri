import { Context } from '@deepseek-ai/cordis';
import AuthorizationService from '@deepseek-ai/dsh-authorization';
import { CredentialProvider } from '@deepseek-ai/dsh-credentials';
import { createLaunchEnvironmentSnapshot, DSH_LAUNCH_ENVIRONMENT_KEY } from '@deepseek-ai/dsh-launch-environment';
import { address, check, VaultError } from './seal.mjs';
import { initialize, storage } from './storage.mjs';

const codes = new Set(['INVALID_BINDING', 'KEY_UNAVAILABLE', 'UNREADABLE', 'BINDING_MISMATCH',
  'UNKNOWN_FORMAT', 'UNSUPPORTED_GRANT', 'UNSUPPORTED_PLATFORM', 'REVISION_LIMIT', 'SEAL_FAILED',
  'UNSAFE_LOCATION', 'CREATE_REFUSED', 'UNAVAILABLE', 'CHANGED', 'WRITE_FAILED', 'VERIFY_FAILED',
  'COMMIT_UNKNOWN', 'BUSY', 'MUTATION_FAILED', 'OUT_OF_SCOPE']);
function safe(error) {
  return new VaultError(error instanceof VaultError && codes.has(error.code) ? error.code : 'UNAVAILABLE');
}

export async function createVault(source) {
  try { await initialize(source); }
  catch (error) { throw safe(error); }
}

const own = key => check(key === address, 'OUT_OF_SCOPE');
function provider(store) {
  return class GrantStore extends CredentialProvider {
    async resolve() { return undefined; }
    async describe() { return { configured: false, writable: false }; }
    async set() { throw new VaultError('OUT_OF_SCOPE'); }
    async unset() { throw new VaultError('OUT_OF_SCOPE'); }
    async readRecord(key) {
      own(key);
      return (await store.load()).record ?? undefined;
    }
    async describeRecord(key) {
      const record = await this.readRecord(key);
      return record ? { configured: true, kind: 'grant', writable: true }
        : { configured: false, writable: true };
    }
    async listRecords() {
      return (await this.readRecord(address)) ? [{ key: address, kind: 'grant' }] : [];
    }
    async modifyRecord(key, mutate) {
      own(key);
      const outcome = await store.update(mutate);
      if (outcome.changed) this.notifyRecordUpdated(key);
      return outcome.value;
    }
    async deleteRecord(key) {
      own(key);
      const outcome = await store.update(null, true);
      if (outcome.changed) this.notifyRecordUpdated(key);
    }
  };
}

// A dedicated Host, never an overlay on an existing credential provider.
// The callback is trusted application code, not a module supplied by a
// profile. It must await its work; no callback result is forwarded.
export async function withVault(source, use) {
  const ctx = new Context();
  let live = true, store;
  try {
    store = storage(source, () => live);
    ctx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, createLaunchEnvironmentSnapshot([]));
    const Vault = provider(store);
    await ctx.plugin(Vault);
    await ctx.plugin(AuthorizationService);
    check(ctx.get('credentials') instanceof Vault && ctx.get('authorization'), 'UNAVAILABLE');
    if (use !== undefined) {
      // Authenticate current ciphertext before admitting an authorization
      // flow. The writer checks it again under the official lock.
      await store.load();
      await use(ctx, address);
    }
    const { record, revision } = await store.load();
    return { configured: !!record, revision };
  } catch (error) {
    // The authorization service confirms presence after commit. A failure
    // in that check or in the consumer is not proof that nothing changed.
    if (store?.wrote) throw new VaultError('COMMIT_UNKNOWN');
    throw safe(error);
  } finally {
    live = false;
    await ctx.fiber.dispose();
  }
}
