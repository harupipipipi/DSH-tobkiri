import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { readFileSync, writeFileSync, mkdirSync, lstatSync, readdirSync, openSync, closeSync, fstatSync, realpathSync, constants } from 'node:fs';
import { BASE, WEB, THEME, ID, DSH, check, digest, encode, sha } from './artifact.mjs';

const BOOT = '@deepseek-ai/dsh-app-boot';
const APP = '@deepseek-ai/dsh';
const patch = 'cordis.patch.yml';
const pins = {
  [APP]: ['b046f062d3d2fbebddd7e57baa69ce97ccd9eeec95ca7e8819429368f908d96a'],
  [BOOT]: ['6a7bae862162e1c16818023fea06447ea3bc75f8631f9f4ed62439aef47815a5', 'lib/index.js'],
  [BASE]: ['160d5cb9e261bdffd28382dc162c49e69cc8e8f512cf3b370665908deea21258', patch],
  [WEB]: ['690852958842df957ca8e45588423281cc1ff081d3a0e56e5499b10a3cd51994', patch,
    ...['standard', 'chat', 'ptc', 'minimal', 'cordis'].map(name => 'presets/' + name + '.patch.yml')],
  [THEME]: ['5950cfb793d9b922144a4963e88479d733a92d2819ad06b57d371cabc2715173', 'lib/index.js'],
};

// The installed app imports Boot. The Web bundle inserts and declares
// ui-theme, so the Loader resolves that row from Web's real manifest.
// Resolve only these fixed names; never import a second, unverified copy.
function checkBindings(paths) {
  for (const [owner, dependency] of [[APP, BOOT], [WEB, THEME]]) {
    const from = createRequire(join(realpathSync.native(paths[owner]), 'package.json'));
    // Probe again rather than relying on a cached require.resolve result.
    const dirs = from.resolve.paths(dependency) ?? [];
    const nearest = dirs.map(dir => join(dir, dependency))
      .find(dir => lstatSync(dir, { throwIfNoEntry: false }));
    check(nearest && realpathSync.native(nearest) === realpathSync.native(paths[dependency]), 'wrong-resolution');
  }
}

// Resolve from this CLI's installation only. The candidate cannot choose
// dependencies, module specifiers or the files inspected here.
export async function host() {
  const paths = {};
  const components = {};
  for (const [id, [pin, ...files]] of Object.entries(pins)) {
    const dir = dirname(fileURLToPath(import.meta.resolve(id + '/package.json')));
    paths[id] = dir;
    const hashes = ['package.json', ...files].map(file => sha(readFileSync(join(dir, file))));
    check(digest(hashes) === pin, 'wrong-installation');
    components[id] = pin;
  }
  checkBindings(paths);
  const boot = await import('@deepseek-ai/dsh-app-boot');
  const { Config } = await import('@deepseek-ai/dsh-client-ui-theme');
  check(boot.getDshRuntimeVersion() === DSH, 'wrong-installation');
  const anchor = join(paths[APP], 'package.json');
  return { components, paths, boot, Config, anchor };
}

export function checkCandidate(runtime, bundle) {
  const { manifest, patch } = bundle;
  check(!runtime.boot.evaluatePluginCompatibility(manifest, {}, DSH), 'incompatible');
  const live = runtime.Config(structuredClone(patch[0].config));
  check(Object.entries(patch[0].config).every(([key, value]) => live[key].get() === value), 'incompatible');
}

export function directory(path) {
  const stat = lstatSync(path);
  check(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077), 'unsafe-directory');
  return path;
}

export function owned(path, limit) {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(file);
    check(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid() &&
      !(stat.mode & 0o077) && stat.size <= limit, 'unexpected-file');
    return readFileSync(file);
  } finally { closeSync(file); }
}

const bundles = [BASE, WEB, ID];
const profileData = (profile, version) => ({
  name: 'dsh-profile-' + profile, private: true, dependencies: { [ID]: version },
  dsh: { profile: { bundles } },
});

function locations(home, profile) {
  const dir = resolve(home, 'profiles', profile);
  return { dir, modules: join(dir, 'node_modules'), local: join(dir, 'node_modules', ID) };
}

// Do not follow profile-local redirects or read settings, approvals,
// conversation state or the home of a pre-existing DSH installation.
export function verify(runtime, home, profile, bundle) {
  checkBindings(runtime.paths);
  const { dir, modules, local } = locations(home, profile);
  for (const p of [home, join(home, 'profiles'), dir, modules, local]) directory(p);
  for (const file of [join(home, patch), join(dir, 'compatibility.json'), join(home, '.env')]) {
    check(!lstatSync(file, { throwIfNoEntry: false }), 'unreviewed-overlay');
  }
  const root = lstatSync(join(dir, 'cordis.yml'), { throwIfNoEntry: false });
  check(!root || (root.isFile() && root.nlink === 1 && root.uid === process.getuid()), 'unexpected-file');
  check(isDeepStrictEqual(readdirSync(modules), [ID]) &&
    isDeepStrictEqual(readdirSync(local).sort(), ['cordis.patch.yml', 'package.json']), 'unreviewed-overlay');
  for (const [file, expected] of [
    [join(dir, 'package.json'), encode(profileData(profile, bundle.pin.version))],
    [join(dir, patch), '[]\n'],
    [join(local, 'package.json'), encode(bundle.manifest)],
    [join(local, patch), encode(bundle.patch)],
  ]) {
    check(owned(file, 16384).equals(Buffer.from(expected)), 'changed-materialization');
  }
  for (const id of bundles) {
    const resolved = runtime.boot.resolveBundleDir('dsh', id, runtime.anchor, dir);
    check(resolved === (id === ID ? local : runtime.paths[id]), 'wrong-resolution');
  }
}

// Work only in a new, private home. Nothing here starts a plugin, an app,
// a package manager or a provider. Skipped bundles count as failure.
export function prepare(runtime, home, profile, bundle) {
  const { boot, anchor } = runtime;
  const { dir, local } = locations(home, profile);
  checkCandidate(runtime, bundle);
  boot.initProfile(dir, bundles);
  writeFileSync(join(dir, 'package.json'), encode(profileData(profile, bundle.pin.version)));
  writeFileSync(join(dir, patch), '[]\n');
  mkdirSync(local, { recursive: true });
  writeFileSync(join(local, 'package.json'), encode(bundle.manifest), { flag: 'wx' });
  writeFileSync(join(local, patch), encode(bundle.patch), { flag: 'wx' });
  verify(runtime, home, profile, bundle);

  const loaded = boot.loadProfileDirectory('dsh', dir, anchor);
  check(!loaded.skippedBundles.length && loaded.patches.length === 0 &&
    isDeepStrictEqual(loaded.layers.map(l => l.packageName), bundles) &&
    isDeepStrictEqual(loaded.layers[2].patches, bundle.patch), 'skipped-or-invalid-layer');
  const layers = loaded.layers.map(layer => layer.patches);
  let skipped = false;
  const compose = stack => boot.composeEntries(stack, () => { skipped = true; });
  const expected = compose(layers.slice(0, 2));
  const targets = expected.filter(row => row.id === 'ui-theme' || row.name === THEME);
  check(!skipped && targets.length === 1 && targets[0].id === 'ui-theme' && targets[0].name === THEME &&
    !targets[0].disabled && targets[0].config === undefined, 'unexpected-composition');
  targets[0].config = bundle.patch[0].config;
  const actual = compose(layers);
  check(!skipped && isDeepStrictEqual(expected, actual), 'unexpected-composition');
  verify(runtime, home, profile, bundle);
  return { entries: actual.length, target: 'ui-theme', skipped: 0 };
}
