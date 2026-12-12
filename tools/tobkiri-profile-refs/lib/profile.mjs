import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getDshRuntimeVersion, initProfile, loadProfileDirectory, resolveProfileDir,
} from '@deepseek-ai/dsh-app-boot';
import { credentialRef } from '@deepseek-ai/dsh-credentials';
import { parseCredentialsDocument } from '@deepseek-ai/dsh-credentials-local';

const scopes = new Map([['model', 'TOBKIRI_LOCAL_MODEL_KEY'], ['search', 'TOBKIRI_LOCAL_SEARCH_KEY']]);
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const json = value => JSON.stringify(value) + '\n';
const create = (path, text) => writeFileSync(path, text, { flag: 'wx', mode: 0o600 });
const pass = condition => { if (!condition) throw Error('unavailable'); };
const header = ({ id, name, ref }) => '# tobkiri-v1 ' + id + ' ' + name + ' ' + ref + '\nversion: 1\n';

function location() {
  pass(process.platform === 'linux' && constants.O_NOFOLLOW && getDshRuntimeVersion() === '0.3.0-rc.1');
  // Never look up another home or enumerate profiles. This is a separate
  // deployment root under the explicit working directory of this tool.
  return join(process.cwd(), '.tobkiri-profile-host');
}
function privateDir(path) {
  const stat = lstatSync(path, { bigint: true });
  pass(stat.isDirectory() && stat.uid === BigInt(process.getuid()) && (stat.mode & 0o7777n) === 0o700n
    && realpathSync(path) === path);
  return String(stat.dev) + ':' + String(stat.ino);
}
function revision(path) {
  const info = lstatSync(path, { bigint: true });
  pass(info.isFile() && info.nlink === 1n);
  return [info.dev, info.ino, info.mtimeNs, info.ctimeNs, info.size].join(':');
}
function readPrivate(path, max = 1024) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    pass(stat.isFile() && stat.uid === process.getuid() && stat.nlink === 1 && (stat.mode & 0o7777) === 0o600);
    pass(stat.size > 0 && stat.size <= max);
    const bytes = readFileSync(fd);
    pass(bytes.length === stat.size);
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } finally { closeSync(fd); }
}
function homeProof(home) {
  const serial = privateDir(home);
  const text = readPrivate(join(home, '.scope.json'));
  const { id } = JSON.parse(text);
  pass(uuid(id) && text === json({ version: 1, id, serial, profiles: privateDir(join(home, 'profiles')) }));
  return id;
}

export function createHome() {
  const home = location();
  mkdirSync(home, { mode: 0o700 });
  create(join(home, '.gitignore'), '*\n');
  const profiles = join(home, 'profiles');
  mkdirSync(profiles, { mode: 0o700 });
  create(join(home, '.scope.json'), json({
    version: 1, id: randomUUID(), serial: privateDir(home), profiles: privateDir(profiles),
  }));
}
function target(alias, source) {
  pass(typeof alias === 'string' && /^[a-z][a-z0-9-]{0,30}$/.test(alias) && scopes.has(source));
  const home = location(), homeId = homeProof(home);
  const name = 'tobkiri-ref-' + alias;
  const dir = resolveProfileDir(name, home);
  return { home, homeId, name, dir, ref: credentialRef(scopes.get(source)) };
}
function binding(t, id) {
  return { version: 1, homeId: t.homeId, id, serial: privateDir(t.dir), name: t.name, ref: t.ref };
}
function file(t, id) {
  return join(t.dir, '.local-ref-' + id + '.yaml');
}

// initProfile fills only an exclusive, freshly created directory. If a
// partial setup remains, it is never completed, reused or removed for you.
export function authorize(alias, source) {
  const t = target(alias, source);
  mkdirSync(t.dir, { mode: 0o700 });
  const mark = binding(t, randomUUID());
  initProfile(t.dir, []);
  create(file(t, mark.id), header(mark));
  create(join(t.dir, '.binding.json'), json(mark));
}

// No arbitrary record/refs, .env imports, unversioned flat-file conversion,
// unknown encoding or alternate paths. Refuse unsupported input before the
// provider loads anything, and never relay parser errors or a masked prefix.
export function select(alias, source) {
  const t = target(alias, source);
  privateDir(t.dir);
  const raw = readPrivate(join(t.dir, '.binding.json'));
  const { id } = JSON.parse(raw);
  pass(uuid(id) && raw === json(binding(t, id)));
  const path = file(t, id);
  const title = header({ ...t, id });
  const stamp = revision(path);
  const text = readPrivate(path, 4096);
  pass(stamp === revision(path));
  pass(text.startsWith(title));
  const tail = text.slice(title.length);
  if (tail !== '' && tail !== 'refs: {}\n') {
    const prefix = 'refs:\n  ' + t.ref + ': ';
    pass(tail.startsWith(prefix) && /^[A-Za-z][A-Za-z0-9._~-]{0,254}\n$/.test(tail.slice(prefix.length)));
  }
  const parsed = parseCredentialsDocument(text, 'dedicated profile');
  pass(!parsed.records.size && !parsed.ignoredKeys.length && (!parsed.refs.size
    || (parsed.refs.size === 1 && parsed.refs.has(t.ref))));
  // The only manifest admitted is the empty official profile initialized
  // above. Refuse other bundles before resolution and skip all user layers.
  const expected = { name: 'dsh-profile-' + t.name, private: true, dependencies: {}, dsh: { profile: { bundles: [] } } };
  const manifest = join(t.dir, 'package.json');
  const stat = lstatSync(manifest);
  pass(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid()
    && !(stat.mode & 0o022) && stat.size < 1024
    && readFileSync(manifest, 'utf8') === JSON.stringify(expected, null, 2) + '\n');
  const installAnchor = fileURLToPath(new URL('../package.json', import.meta.url));
  const profile = loadProfileDirectory('tobkiri-profile-refs', t.dir, installAnchor, { userLayer: false });
  pass(profile.name === t.name && !profile.layers.length && !profile.skippedBundles.length && !profile.patches.length);
  return { path, ref: t.ref, stamp, identity: id, configured: parsed.refs.has(t.ref), profileContext: {
    name: t.name, dir: t.dir, patchPath: profile.patchPath, installAnchor, cwd: process.cwd(),
    home: t.home, startedBundles: [], overlayPaths: [], telemetryDisabledEnv: '1',
  } };
}
