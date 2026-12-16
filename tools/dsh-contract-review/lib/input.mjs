import { createHash } from 'node:crypto';
import semver from 'semver';

export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const digest = data => sha(JSON.stringify(data));
export const MAX = 65536;
export const fields = ['preference', 'fontSize', 'codeFontSize', 'terminalFontSize'];
export const target = '@deepseek-ai/dsh-client-ui-theme';
export const hostNames = new Set(['@deepseek-ai/dsh', '@deepseek-ai/dsh-web-app', target]);

export class Refusal extends Error {}
export function requireThat(value, code = 'unsupported-declaration') {
  if (!value) throw new Refusal(code);
}
function shape(obj, allowed, code) {
  requireThat(obj !== null && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).every(k => allowed.includes(k)), code);
}
const version = /^(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4})(?:-rc\.[0-9]{1,3})?$/;
function fixed(s) { return typeof s === 'string' && version.test(s) && semver.valid(s) === s; }
function range(s) {
  return typeof s === 'string' && s.length <= 52 &&
    s.split(' ').length <= 2 && s.split(' ').every(part => fixed(part.replace(/^(?:[~^]|[<>]=?)/, ''))) &&
    semver.validRange(s) !== null;
}
function name(id) {
  return typeof id === 'string' && id.length <= 48 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id) &&
    !/[a-z0-9]{17}|^(?:sk-|ghp-|akia|asia|tobkiri-review-)|credential|secret|password|token|api-key/.test(id);
}

function text(data, code) {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data); }
  catch { throw new Refusal(code); }
}

// Each selected declaration is a virtual bundle. A path is only a key in
// that bundle. Nothing in the input can cause a filesystem or URL lookup.
function guidance(ref, file, involved) {
  if (ref === undefined) {
    requireThat(file === undefined, 'undeclared-guide');
    return { state: 'not-declared' };
  }
  shape(ref, ['version', 'path'], 'invalid-guide');
  requireThat(ref.version === 1 && typeof ref.path === 'string' &&
    /^docs\/[a-z][a-z0-9_-]{0,47}\.md$/.test(ref.path), 'invalid-guide');
  const pathSha256 = sha(ref.path);
  if (file === undefined) return { state: 'not-supplied', pathSha256 };
  shape(file, ['path', 'kind', 'base64'], 'invalid-guide');
  requireThat(file.path === ref.path && file.kind === 'file' && typeof file.base64 === 'string' &&
    file.base64.length <= 10924, 'invalid-guide');
  const bytes = Buffer.from(file.base64, 'base64');
  requireThat(bytes.length <= 8192 && bytes.toString('base64') === file.base64, 'invalid-guide');
  const md = text(bytes, 'invalid-guide').replaceAll('\r\n', '\n');
  requireThat(!/\p{C}/u.test(md.replaceAll('\n', '').replaceAll('\t', '')), 'invalid-guide');

  // Deliberately no Markdown renderer, links, arbitrary excerpts or model.
  // Only the optional recommendation in this fixed two-line header is read.
  const [header, row] = md.split('\n', 2);
  const pick = header === '# Display review v1' && row?.startsWith('Prefer: ') ? row.slice(8) : null;
  return { state: 'present', pathSha256, contentSha256: sha(bytes),
    preference: involved.includes(pick) ? pick : null };
}

function themeConfig(config, allowReset = false) {
  shape(config, fields, 'unsupported-contract');
  requireThat((allowReset || Object.keys(config).length > 0) && Object.entries(config).every(([k, value]) =>
    k === 'preference' ? ['light', 'dark', 'system'].includes(value)
      : Number.isSafeInteger(value) && value >= 0 && value <= 999), 'unsupported-value');
}

// Synthetic post-bundle controls, not patch files or settings documents.
// Construct the target ourselves. Never allow a bundle to move above these rows.
function laterTheme(value) {
  if (value === undefined) return [];
  const code = 'unsupported-later-theme';
  shape(value, ['profile', 'home', 'overlays'], code);
  const rows = [];
  function add(source, patch) {
    shape(patch, ['config', 'disabled'], code);
    requireThat(Object.keys(patch).length > 0, code);
    if (Object.hasOwn(patch, 'config')) themeConfig(patch.config, true);
    if (Object.hasOwn(patch, 'disabled')) requireThat(typeof patch.disabled === 'boolean', code);
    rows.push({ source, row: { id: 'ui-theme', name: target, ...patch } });
  }
  if (Object.hasOwn(value, 'profile')) add('profile', value.profile);
  if (Object.hasOwn(value, 'home')) add('home', value.home);
  if (Object.hasOwn(value, 'overlays')) {
    requireThat(Array.isArray(value.overlays) && value.overlays.length <= 8, code);
    value.overlays.forEach((patch, i) => add('overlay:' + (i + 1), patch));
  }
  requireThat(rows.length > 0, code);
  return rows;
}

function layer(input, involved) {
  shape(input, ['manifest', 'patch', 'document']);
  const { manifest: m, patch } = input;
  shape(m, ['name', 'version', 'engines', 'peerDependencies', 'dsh', 'tobkiriReview']);
  requireThat(name(m.name) && fixed(m.version), 'unsupported-identity');
  shape(m.dsh, ['manifestVersion', 'bundle']);
  shape(m.dsh.bundle, ['patch']);
  requireThat(m.dsh.manifestVersion === 1 && m.dsh.bundle.patch === 'cordis.patch.yml');
  if (m.engines !== undefined) {
    shape(m.engines, ['dsh']);
    requireThat(range(m.engines.dsh), 'unsupported-requirement');
  }
  const peers = m.peerDependencies === undefined ? {} : m.peerDependencies;
  shape(peers, [...hostNames, ...involved.filter(x => x !== m.name)], 'unsupported-peer');
  requireThat(Object.values(peers).every(range), 'unsupported-requirement');
  requireThat(Array.isArray(patch) && patch.length === 1, 'unsupported-overlay');
  shape(patch[0], ['id', 'name', 'config'], 'unsupported-overlay');
  const { id, name: plugin, config } = patch[0];
  requireThat(id === 'ui-theme' && (plugin === undefined || plugin === target), 'unsupported-contract');
  themeConfig(config);
  const guide = guidance(m.tobkiriReview, input.document, involved);
  return { manifest: m, patch, config, source: {
    id: m.name, version: m.version, declarationSha256: digest({ manifest: m, patch }), guide,
  } };
}

export function parse(bytes) {
  requireThat(bytes instanceof Uint8Array && bytes.byteLength > 0 && bytes.byteLength <= MAX, 'size-limit');
  const raw = text(bytes, 'invalid-json');
  let data;
  try {
    data = JSON.parse(raw);
    // Require JSON.stringify spelling except for whitespace. A duplicate
    // key or an equivalent escaped key may not silently replace an earlier one.
    const compact = raw.replace(/"(?:[^"\\]|\\.)*"|\s+/gu, s => s.startsWith('"') ? s : '');
    requireThat(compact === JSON.stringify(data));
  } catch { throw new Refusal('invalid-json'); }
  shape(data, ['format', 'runtime', 'layers', 'laterTheme']);
  requireThat(data.format === 'dsh-display-review/1' && fixed(data.runtime), 'unsupported-format');
  requireThat(Array.isArray(data.layers) && data.layers.length === 2, 'two-layers-required');
  const ids = data.layers.map(item => item?.manifest?.name);
  requireThat(ids.every(name) && ids[0] !== ids[1], 'ambiguous-identity');
  return { runtime: data.runtime, layers: data.layers.map(x => layer(x, ids)),
    later: laterTheme(data.laterTheme), inputSha256: sha(bytes) };
}
