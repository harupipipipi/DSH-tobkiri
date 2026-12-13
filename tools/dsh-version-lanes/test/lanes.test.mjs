import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { artifact, BASE, decode, digest, DSH, ID, resolveRequirements, sha, THEME, WEB, Refusal } from '../lib/artifact.mjs';
import { prepare, verify } from '../lib/host.mjs';

const v1 = '1.0.0', v2 = '2.0.0';
const fixture = version => JSON.parse(readFileSync(new URL('../examples/' + version + '.json', import.meta.url)));
const first = 'primary', second = 'preview';
function store(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'version-lanes-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const call = (args, input = '', status = 0) => {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../lanes.mjs', import.meta.url)), ...args], {
      cwd, encoding: 'utf8', input, timeout: 15000, env: {
        HOME: cwd, PATH: process.env.PATH, DSH_TELEMETRY_DISABLED: '1',
        ...(process.env.NODE_OPTIONS ? { NODE_OPTIONS: process.env.NODE_OPTIONS } : {}),
      },
    });
    assert.equal(result.stderr, '');
    assert.equal(result.status, status);
    assert.doesNotMatch(result.stdout, /DUMMY|private-path/);
    const message = JSON.parse(result.stdout);
    assert.equal(message.activated, false);
    return message;
  };
  const retain = (doc, status) => call(['retain'], JSON.stringify(doc), status);
  const choose = (profile, version) => {
    const review = call(['review', profile, version]);
    const receipt = call(['select', profile, version, review.reviewId]);
    assert.deepEqual(receipt.requirement_resolution, review.requirement_resolution);
    assert.equal(receipt.preflight.skipped, 0);
    assert.equal(receipt.preflight.target, 'ui-theme');
    return call(['current', profile]);
  };
  const root = join(cwd, '.dsh-version-lanes');
  const ledger = () => readFileSync(join(root, 'ledger.json'));
  assert.equal(call(['init']).status, 'created');
  return { cwd, root, ledger, call, retain, choose };
}

test('any/all are resolved per provider, groups are conjunctive, ambiguity has no implicit winner', () => {
  const doc = fixture(v1);
  const resolve = () => resolveRequirements(artifact(doc).manifest);
  const [any, all] = resolve();
  assert.equal(any.reason, 'prefer-pack');
  assert.equal(any.selected, WEB);
  assert.equal(all.selected, THEME);
  const requirements = doc.manifest.tobkiriRevision.requirements;
  requirements[0].prefer_pack = false;
  assert.equal(resolve()[0].reason, 'ambiguous');
  assert.equal(resolve()[0].selected, null);
  requirements[1].tags = ['web', 'palette'];
  assert.equal(resolve()[1].reason, 'missing');
  requirements[1].tags = ['web', 'unknown'];
  requirements[1].mode = 'any';
  assert.equal(resolve()[1].selected, WEB);
});

test('only exact owner declarations; no executable rows, unsafe tags, other publishers or permissions', () => {
  for (const change of [
    x => { x.manifest.scripts = {}; },
    x => { x.manifest.author = 'another'; },
    x => { x.manifest.name = 'another'; },
    x => { x.manifest.version = '^1.0.0'; },
    x => { x.manifest.dsh.bundle.patch = 'another'; },
    x => { x.manifest.peerDependencies[THEME] = '0.0.1'; },
    x => { x.manifest.engines.dsh = '0.0.1'; },
    x => { x.manifest.tobkiriRevision.permissions = ['other']; },
    x => { x.manifest.tobkiriRevision.requirements[0].tags = ['01945e16-b9f8-7000-a000-000000000001']; },
    x => { x.patch[0].config.fontSize = 23; },
    x => { x.patch[0].config.preference = { other: true }; },
    x => { x.patch[0].config = { more: true }; },
    x => { x.patch.push({ insert: [] }); },
  ]) {
    const data = fixture(v1);
    change(data);
    assert.throws(() => artifact(data), Refusal);
  }
  assert.throws(() => decode(Buffer.from('{"x":1,"x":2}')), Refusal);
  assert.throws(() => decode(Buffer.from([255])), Refusal);
  assert.throws(() => decode(Buffer.alloc(8193)), Refusal);
});

test('inventory is not activation; reject contradictory receipts even with a matching outer checksum', t => {
  const { call, root, ledger } = store(t);
  const data = JSON.parse(ledger()).data;
  data.bundles = [v1, v2].map(v => artifact(fixture(v)));
  data.selections = data.bundles.map(({ manifest, pin }, i) => ({
    profile: first, generation: 'run-00000000-0000-4000-8000-00000000000' + i,
    revision: i + 1, pin, runtime: DSH, reviewId: digest([i, pin]), components: {},
    requirement_resolution: resolveRequirements(manifest),
    permissionDelta: { added: [], removed: [] }, preflight: { entries: 1, target: 'ui-theme', skipped: 0 },
  }));
  const save = value => writeFileSync(join(root, 'ledger.json'), JSON.stringify({ data: value, sha256: digest(value) }));
  save(data);
  const list = call(['list']);
  assert.equal(list.status, 'inventory-only');
  assert.deepEqual(list.selections[0], { profile: first, pin: data.bundles[1].pin });
  assert.equal(list.selections[1].pin, null);
  assert.deepEqual(readdirSync(join(root, 'homes')), []);
  for (const change of [
    (r, d) => { d.bundles.push(d.bundles[0]); },
    (r, d) => { r.generation = d.selections[0].generation; },
    (r, d) => { r.reviewId = d.selections[0].reviewId; },
    r => { r.revision = 1; },
    r => { r.status = 'applied'; },
    r => { r.preflight.skipped = 1; },
    r => { r.requirement_resolution[0].selected = null; },
    r => { r.permissionDelta.added = ['unexpected']; },
  ]) {
    const invalid = structuredClone(data);
    change(invalid.selections[1], invalid);
    save(invalid);
    const before = ledger();
    assert.equal(call(['list'], '', 2).code, 'changed-ledger');
    assert.deepEqual(ledger(), before);
  }
});

test('the app and Web importer must resolve the pinned Boot and Theme, not a nested copy', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'lane-bindings-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const app = '@deepseek-ai/dsh', boot = '@deepseek-ai/dsh-app-boot';
  const paths = {};
  const bundle = artifact(fixture(v1));
  // No dependency is executed. Empty files let Node resolve paths from two
  // importers independently of the packages installed by the test runner.
  function inert(parent, name, version) {
    const path = join(parent, 'node_modules', name);
    mkdirSync(join(path, 'lib'), { recursive: true });
    writeFileSync(join(path, 'package.json'), JSON.stringify({ name, version, main: 'lib/index.js' }));
    writeFileSync(join(path, 'lib/index.js'), '');
    return path;
  }
  for (const name of [app, boot, BASE, WEB, THEME]) paths[name] = inert(cwd, name, DSH);
  let target = { id: 'ui-theme', name: THEME }, duplicate = false;
  const runtime = {
    paths, Config: config => Object.fromEntries(Object.entries(config).map(([k, v]) => [k, { get: () => v }])),
    boot: {
      evaluatePluginCompatibility() {},
      initProfile(dir) { mkdirSync(dir, { recursive: true }); },
      resolveBundleDir(_, name, anchor, dir) { return name === ID ? join(dir, 'node_modules', ID) : paths[name]; },
      loadProfileDirectory() {
        return { skippedBundles: [], patches: [], layers: [BASE, WEB, ID].map(packageName =>
          ({ packageName, patches: packageName === ID ? bundle.patch : [] })) };
      },
      composeEntries(layers) {
        const row = { ...target, ...(layers.length === 3 ? { config: bundle.patch[0].config } : {}) };
        return duplicate ? [row, { id: 'another-theme', name: THEME }] : [row];
      },
    },
  };
  const home = join(cwd, 'selected');
  const previous = process.umask(0o077);
  try {
    prepare(runtime, home, first, bundle);
    for (const [owner, name] of [[WEB, THEME], [app, boot]]) {
      const nested = inert(paths[owner], name, '0.2.0');
      assert.throws(() => verify(runtime, home, first, bundle), { message: 'wrong-resolution' });
      rmSync(nested, { recursive: true, force: true });
      symlinkSync(paths[name], nested, 'dir');
      verify(runtime, home, first, bundle);
    }
    duplicate = true;
    assert.throws(() => prepare(runtime, join(cwd, 'duplicate'), first, bundle),
      { message: 'unexpected-composition' });
    duplicate = false;
    target = { ...target, disabled: true };
    assert.throws(() => prepare(runtime, join(cwd, 'disabled'), first, bundle),
      { message: 'unexpected-composition' });
  } finally { process.umask(previous); }
});

test('a pending writer prevents current from recommending an old home; list stays inventory-only', t => {
  const { call, retain, choose, root, ledger } = store(t);
  retain(fixture(v1));
  const one = choose(first, v1);
  const before = ledger();
  mkdirSync(join(root, 'busy'));
  assert.equal(call(['current', first], '', 2).code, 'busy');
  assert.equal(call(['list']).status, 'inventory-only');
  assert.deepEqual(ledger(), before);
  rmSync(join(root, 'busy'), { recursive: true });
  assert.deepEqual(call(['current', first]), one);
});

test('each version keeps exact files; retaining, switching and rolling back never reuse a home', t => {
  const { cwd, call, retain, choose, ledger } = store(t);
  const one = retain(fixture(v1));
  const original = choose(first, v1);
  const two = retain(fixture(v2));
  assert.equal(one.pin.id, two.pin.id);
  assert.notEqual(one.pin.sha256, two.pin.sha256);
  assert.deepEqual(call(['current', first]), original);
  const other = choose(second, v2);
  const updated = choose(first, v2);
  const rollback = choose(first, v1);
  assert.equal(rollback.revision, 3);
  assert.deepEqual(call(['current', second]), other);
  const snapshots = [original, other, updated, rollback];
  assert.equal(new Set(snapshots.map(row => row.home)).size, 4);
  for (const row of snapshots) {
    const dir = join(cwd, row.home, 'profiles', row.profile);
    assert(!existsSync(join(dir, 'compatibility.json')));
    assert.deepEqual(row.permissionDelta, { added: [], removed: [] });
    for (const [file, key] of [['package.json', 'manifest'], ['cordis.patch.yml', 'patch']]) {
      const content = readFileSync(join(dir, 'node_modules', ID, file));
      assert.equal(sha(content), row.pin.hashes[key]);
      assert.deepEqual(JSON.parse(content), fixture(row.pin.version)[key]);
    }
  }
  const saved = JSON.parse(ledger()).data.selections;
  assert.deepEqual(saved.map(row => row.pin), snapshots.map(row => row.pin));
  assert.deepEqual(saved.at(-1).requirement_resolution, rollback.requirement_resolution);
});

test('review IDs bind the store, catalog, generation, profile and exact choice; cancellation revokes', t => {
  const { call, retain, ledger } = store(t);
  const other = store(t);
  retain(fixture(v1));
  other.retain(fixture(v1));
  const review = () => call(['review', first, v1]).reviewId;
  const old = review();
  assert.equal(other.call(['select', first, v1, old], '', 2).code, 'stale-or-unresolved');
  retain(fixture(v2));
  const id = review();
  const original = ledger();
  for (const [p, v, token] of [[first, v1, old], [second, v1, id], [first, v2, id]]) {
    assert.equal(call(['select', p, v, token], '', 2).code, 'stale-or-unresolved');
  }
  assert.deepEqual(ledger(), original);
  assert.equal(call(['cancel', first, v1, id]).status, 'cancelled');
  assert.equal(call(['select', first, v1, id], '', 2).code, 'stale-or-unresolved');
  const fresh = review();
  call(['select', first, v1, fresh]);
  assert.equal(call(['select', first, v1, fresh], '', 2).code, 'stale-or-unresolved');
});

test('unresolved or ambiguous groups, duplicate versions and malformed bundles do not change a selection', t => {
  const { call, retain, choose, ledger } = store(t);
  retain(fixture(v1));
  const original = choose(first, v1);
  const data = fixture(v2);
  data.manifest.tobkiriRevision.requirements[0].prefer_pack = false;
  data.manifest.tobkiriRevision.requirements[1].tags = ['missing'];
  retain(data);
  const before = ledger();
  const review = call(['review', first, v2], '', 2);
  assert.deepEqual(review.requirement_resolution.map(r => r.reason), ['ambiguous', 'missing']);
  assert.equal(review.reviewId, null);
  assert.equal(call(['select', first, v2, 'none'], '', 2).code, 'stale-or-unresolved');
  assert.equal(retain(fixture(v2), 2).code, 'version-already-retained');
  assert.equal(call(['retain'], '{"private-path":"DUMMY"}', 2).status, 'refused');
  assert.equal(call(['init'], '', 2).code, 'new-store-required');
  assert.deepEqual(ledger(), before);
  assert.deepEqual(call(['current', first]), original);
});

test('changed, linked or missing bytes and added overrides are refused, never replaced with an older selection', t => {
  const { cwd, call, retain, choose, ledger } = store(t);
  retain(fixture(v1)); retain(fixture(v2));
  const one = choose(first, v1);
  const two = choose(first, v2);
  const before = ledger();
  const path = row => join(cwd, row.home, 'profiles', first, 'node_modules', ID, 'cordis.patch.yml');
  const overlay = join(cwd, two.home, 'cordis.patch.yml');
  writeFileSync(overlay, '[]');
  assert.equal(call(['current', first], '', 2).code, 'unreviewed-overlay');
  rmSync(overlay);
  writeFileSync(path(two), '[]');
  assert.equal(call(['current', first], '', 2).code, 'changed-materialization');
  rmSync(path(two));
  assert.equal(call(['current', first], '', 2).status, 'refused');
  symlinkSync(path(one), path(two));
  assert.equal(call(['current', first], '', 2).status, 'refused');
  assert.deepEqual(ledger(), before);
  assert.equal(choose(first, v1).revision, 3);
});

test('a failure creating an isolated home keeps both previous selection and original files', { skip: process.getuid?.() === 0 }, t => {
  const { root, call, retain, choose, ledger } = store(t);
  retain(fixture(v1)); retain(fixture(v2));
  const old = choose(first, v1);
  const token = call(['review', first, v2]).reviewId;
  const homes = join(root, 'homes');
  const before = ledger();
  chmodSync(homes, 0o500);
  try { assert.equal(call(['select', first, v2, token], '', 2).status, 'refused'); }
  finally { chmodSync(homes, 0o700); }
  assert.deepEqual(ledger(), before);
  assert.deepEqual(readdirSync(homes), [old.generation]);
  assert.deepEqual(call(['current', first]), old);
});

test('two simultaneous confirmations cannot publish a second copy of the same review', async t => {
  const { cwd, root, call, retain } = store(t);
  retain(fixture(v1));
  const id = call(['review', first, v1]).reviewId;
  const execute = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      fileURLToPath(new URL('../lanes.mjs', import.meta.url)), 'select', first, v1, id,
    ], { cwd, env: { HOME: cwd, PATH: process.env.PATH, DSH_TELEMETRY_DISABLED: '1',
      ...(process.env.NODE_OPTIONS ? { NODE_OPTIONS: process.env.NODE_OPTIONS } : {}) } });
    let text = '';
    child.stdout.on('data', chunk => { text += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, text }));
  });
  const results = await Promise.all([execute(), execute()]);
  assert.deepEqual(results.map(r => r.code).sort(), [0, 2]);
  assert(['busy', 'stale-or-unresolved'].includes(JSON.parse(results.find(r => r.code === 2).text).code));
  assert.equal(call(['current', first]).reviewId, id);
  assert.equal(readdirSync(join(root, 'homes')).length, 1);
});

test('a full shared history refuses review before issuing an unusable confirmation', t => {
  const { call, root, ledger } = store(t);
  const data = JSON.parse(ledger()).data;
  data.bundles = [v1, v2].map(v => artifact(fixture(v)));
  // Inventory fixtures only: do not create, activate or delete a selected home.
  for (const count of [62, 63, 64, 65]) {
    data.selections = Array.from({ length: count }, (_, i) => {
      const { manifest, pin } = data.bundles[i % 2];
      return {
        profile: i < 2 ? second : first, revision: i < 2 ? i + 1 : i - 1,
        generation: 'run-00000000-0000-4000-8000-' + String(i).padStart(12, '0'),
        pin, runtime: DSH, reviewId: digest([i, pin]), components: {},
        requirement_resolution: resolveRequirements(manifest),
        permissionDelta: { added: [], removed: [] }, preflight: { entries: 1, target: 'ui-theme', skipped: 0 },
      };
    });
    writeFileSync(join(root, 'ledger.json'), JSON.stringify({ data, sha256: digest(data) }));
    const before = ledger();
    for (const profile of [first, second]) {
      const reply = call(['review', profile, v1], '', count >= 64 ? 2 : 0);
      if (count <= 63) {
        assert.equal(reply.status, 'review-required');
        assert.match(reply.reviewId, /^[a-f0-9]{64}$/);
        if (count === 63) assert.match(reply.warning, /旧版の再選択/);
        else assert.equal(reply.warning, undefined);
      } else if (count === 64) {
        assert.equal(reply.status, 'refused');
        assert.equal(reply.code, 'store-full');
        assert.equal(reply.reviewId, null);
        assert.match(reply.message, /旧版への復旧/);
      } else assert.equal(reply.code, 'changed-ledger');
    }
    assert.deepEqual(ledger(), before);
  }
});
