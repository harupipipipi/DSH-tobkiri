import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DSH, Refusal, check, checkVersion, artifact, decode, digest, resolveRequirements } from './artifact.mjs';
import { checkCandidate, directory, host, owned, prepare, verify } from './host.mjs';

const ROOT = '.dsh-version-lanes';
const LEDGER = join(ROOT, 'ledger.json');
const HOMES = join(ROOT, 'homes');
const BUSY = join(ROOT, 'busy');
const generation = /^run-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const profileNames = ['primary', 'preview'];
const MAX_SELECTIONS = 64;
const sha256Pattern = /^[a-f0-9]{64}$/;

function read() {
  directory(ROOT);
  directory(HOMES);
  const raw = owned(LEDGER, 2 ** 20);
  const { data, sha256 } = JSON.parse(raw);
  check(data.format === 1 && sha256 === digest(data) && Array.isArray(data.bundles) &&
    Array.isArray(data.selections) && data.bundles.length <= 24 && data.selections.length <= MAX_SELECTIONS, 'changed-ledger');
  const versions = new Map();
  for (const bundle of data.bundles) {
    check(isDeepStrictEqual(artifact({ manifest: bundle.manifest, patch: bundle.patch }), bundle) &&
      !versions.has(bundle.pin.version), 'changed-ledger');
    versions.set(bundle.pin.version, bundle);
  }
  // A checksum alone does not show that the selected version resolved its
  // prerequisites or that the recorded preflight succeeded. Never fall back
  // to an earlier row if the latest one is contradictory.
  const revisions = new Map(), homes = new Set(), reviews = new Set();
  for (const row of data.selections) {
    const { profile, generation: home, reviewId, components } = row;
    const item = versions.get(row.pin?.version);
    const revision = (revisions.get(profile) ?? 0) + 1;
    const entries = row.preflight?.entries;
    check(item && profileNames.includes(profile) && typeof home === 'string' && generation.test(home) &&
      !homes.has(home) && typeof reviewId === 'string' && sha256Pattern.test(reviewId) && !reviews.has(reviewId) &&
      Number.isSafeInteger(entries) && entries > 0, 'changed-ledger');
    const resolution = resolveRequirements(item.manifest);
    check(resolution.every(r => r.selected !== null) && isDeepStrictEqual(row, {
      profile, generation: home, revision, pin: item.pin, runtime: DSH, reviewId, components,
      requirement_resolution: resolution, permissionDelta: { added: [], removed: [] },
      preflight: { entries, target: 'ui-theme', skipped: 0 },
    }), 'changed-ledger');
    revisions.set(profile, revision);
    homes.add(home);
    reviews.add(reviewId);
  }
  return { data, sha256 };
}

function save(data) {
  const pending = join(ROOT, 'pending-' + randomUUID());
  const bytes = JSON.stringify({ data, sha256: digest(data) });
  check(Buffer.byteLength(bytes) <= 2 ** 20, 'store-full');
  writeFileSync(pending, bytes, { flag: 'wx', mode: 0o600, flush: true });
  renameSync(pending, LEDGER);
}

// CLI writers serialize in a private, single-owner local directory. Never
// break an abandoned lock automatically or restore from another selection.
function exclusive(action) {
  directory(ROOT);
  try { mkdirSync(BUSY); } catch { throw new Refusal('busy'); }
  try { return action(); } finally { rmdirSync(BUSY); }
}

function latest(data, profile) {
  return data.selections.findLast(row => row.profile === profile);
}
function candidate(data, version) {
  checkVersion(version);
  const item = data.bundles.find(x => x.pin.version === version);
  check(item, 'version-not-retained');
  return item;
}

function review(runtime, state, profile, bundle) {
  checkCandidate(runtime, bundle);
  const previous = latest(state.data, profile);
  const requirement_resolution = resolveRequirements(bundle.manifest);
  const plan = {
    profile, previous: previous?.pin ?? null, pin: bundle.pin,
    appearance: bundle.patch[0].config, runtime: DSH, components: runtime.components,
    requirement_resolution, permissionDelta: { added: [], removed: [] },
    codeIncluded: false, inheritsApprovals: false, isolatedHome: true, changesRunningHost: false,
    nextRevision: (previous?.revision ?? 0) + 1,
  };
  const ready = requirement_resolution.every(r => r.selected !== null);
  if (ready && state.data.selections.length === MAX_SELECTIONS - 1) {
    plan.warning = 'この選択で全 Profile 共有の最後の1枠を使います。以降は旧版の再選択もできません。';
  }
  return { ...plan, status: ready ? 'review-required' : 'unresolved',
    reviewId: ready ? digest({ ledger: state.sha256, plan }) : null };
}

export async function run(args, readInput) {
  const [command, profile, version, confirmation] = args;
  const count = { init: 1, list: 1, retain: 1, review: 3, select: 4, current: 2, cancel: 4 };
  check(Object.hasOwn(count, command) && args.length === count[command], 'usage');
  check(typeof process.getuid === 'function', 'posix-required');
  if (command === 'init') {
    try { mkdirSync(ROOT, { mode: 0o700 }); } catch { throw new Refusal('new-store-required'); }
    mkdirSync(HOMES, { mode: 0o700 });
    writeFileSync(join(ROOT, '.gitignore'), '*\n', { flag: 'wx', mode: 0o600 });
    save({ format: 1, id: randomUUID(), bundles: [], selections: [] });
    return { status: 'created', profiles: profileNames };
  }
  if (profile !== undefined) check(profileNames.includes(profile), 'unknown-profile');
  if (command === 'list') {
    const { data } = read();
    return { status: 'inventory-only', retained: data.bundles.map(b => b.pin),
      selections: profileNames.map(id => ({ profile: id, pin: latest(data, id)?.pin ?? null })) };
  }
  const runtime = await host();
  if (command === 'retain') {
    const item = decode(await readInput());
    checkCandidate(runtime, item);
    return exclusive(() => {
      const { data } = read();
      check(!data.bundles.some(b => b.pin.version === item.pin.version), 'version-already-retained');
      check(data.bundles.length < 24, 'store-full');
      data.bundles.push(item);
      save(data);
      return { status: 'retained-only', pin: item.pin };
    });
  }
  if (command === 'current') {
    check(!lstatSync(BUSY, { throwIfNoEntry: false }), 'busy');
    const state = read();
    const current = latest(state.data, profile);
    check(current, 'no-selection');
    const item = candidate(state.data, current.pin.version);
    check(isDeepStrictEqual(current.components, runtime.components), 'wrong-installation');
    checkCandidate(runtime, item);
    verify(runtime, join(HOMES, current.generation), profile, item);
    check(read().sha256 === state.sha256, 'stale-selection');
    check(!lstatSync(BUSY, { throwIfNoEntry: false }), 'busy');
    return { ...current, home: join(HOMES, current.generation), status: 'verified-for-manual-start' };
  }
  if (command === 'review') {
    const state = read();
    const bundle = candidate(state.data, version);
    if (state.data.selections.length >= MAX_SELECTIONS) {
      return { status: 'refused', code: 'store-full', profile, version, reviewId: null,
        message: '全 Profile 共有の選択履歴が上限です。この保管庫では旧版への復旧を含め、版を選び直せません。' };
    }
    return review(runtime, state, profile, bundle);
  }
  return exclusive(() => {
    const state = read();
    const bundle = candidate(state.data, version);
    const choice = review(runtime, state, profile, bundle);
    check(choice.reviewId && choice.reviewId === confirmation, 'stale-or-unresolved');
    if (command === 'cancel') {
      // Revoking even a pending review advances this store's CAS generation.
      state.data.id = randomUUID();
      save(state.data);
      return { status: 'cancelled', profile, version };
    }
    check(state.data.selections.length < MAX_SELECTIONS, 'store-full');
    const generation = 'run-' + randomUUID();
    const home = join(HOMES, generation);
    mkdirSync(home, { mode: 0o700 });
    const preflight = prepare(runtime, home, profile, bundle);
    check(read().sha256 === state.sha256, 'stale-selection');
    const receipt = {
      profile, generation, revision: choice.nextRevision, pin: choice.pin, runtime: DSH, reviewId: choice.reviewId,
      components: choice.components, requirement_resolution: choice.requirement_resolution,
      permissionDelta: choice.permissionDelta, preflight,
    };
    state.data.selections.push(receipt);
    save(state.data);
    return { status: 'selected-for-next-start', ...receipt };
  });
}
