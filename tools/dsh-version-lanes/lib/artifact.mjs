import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export const ID = 'tobkiri-reading-style';
export const THEME = '@deepseek-ai/dsh-client-ui-theme';
export const BASE = '@deepseek-ai/dsh-base';
export const WEB = '@deepseek-ai/dsh-web-app';
export const DSH = '0.3.0-rc.1';
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const digest = value => sha(JSON.stringify(value));
export const encode = value => JSON.stringify(value, null, 2) + '\n';

export class Refusal extends Error {}
export function check(ok, code = 'invalid-artifact') {
  if (!ok) throw new Refusal(code);
}
export function checkVersion(value) {
  check(typeof value === 'string' && /^(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}$/.test(value), 'invalid-version');
}

// Accept only an inert two-file bundle. Rebuild both documents from safe
// literals instead of handing supplied text, YAML tags or module names to DSH.
export function artifact(input) {
  const version = input?.manifest?.version;
  checkVersion(version);
  const config = input.patch?.[0]?.config;
  const { preference, fontSize } = config ?? {};
  check(['light', 'dark', 'system'].includes(preference) && Number.isInteger(fontSize) && fontSize >= 10 && fontSize <= 22);
  const requirements = input.manifest.tobkiriRevision?.requirements;
  check(Array.isArray(requirements) && requirements.length >= 1 && requirements.length <= 6, 'invalid-requirement');
  const normalized = requirements.map(row => {
    const { mode, tags, prefer_pack } = row ?? {};
    check(['all', 'any'].includes(mode) && typeof prefer_pack === 'boolean' && Array.isArray(tags) &&
      tags.length >= 1 && tags.length <= 6 && new Set(tags).size === tags.length &&
      tags.every(t => typeof t === 'string' && t.length <= 32 && /^[a-z]+(?:-[a-z]+)*$/.test(t) &&
        !/credential|password|secret|token|api-key/.test(t)), 'invalid-requirement');
    return { mode, tags, prefer_pack };
  });
  const manifest = {
    name: ID, version, private: true, author: 'local-owner', engines: { dsh: DSH },
    peerDependencies: { [THEME]: DSH },
    dsh: { manifestVersion: 1, bundle: { patch: 'cordis.patch.yml' } },
    tobkiriRevision: { permissions: [], requirements: normalized },
  };
  const patch = [{ id: 'ui-theme', name: THEME, config: { preference, fontSize } }];
  check(isDeepStrictEqual(input, { manifest, patch }), 'unsupported-bundle');
  const hashes = { manifest: sha(encode(manifest)), patch: sha(encode(patch)) };
  return { manifest, patch, pin: { id: ID, publisher: manifest.author, version, hashes, sha256: digest(hashes) } };
}

export function decode(bytes) {
  check(bytes.length > 0 && bytes.length <= 8192, 'invalid-size');
  let parsed;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    parsed = JSON.parse(text);
    // Require JSON.stringify spelling apart from whitespace: duplicate
    // keys, alternate key escapes and lossy numeric spellings cannot hide.
    const compact = text.replace(/"(?:[^"\\]|\\.)*"|\s+/gu, x => x.startsWith('"') ? x : '');
    check(compact === JSON.stringify(parsed));
  } catch { throw new Refusal('invalid-json'); }
  return artifact(parsed);
}

// Only verified, fixed local display providers take part. There is no
// implicit "first match", installation or authority granted by a tag.
export function resolveRequirements(manifest) {
  const catalog = [
    { id: WEB, kind: 'pack', tags: ['web', 'reading'] },
    { id: THEME, kind: 'extension', tags: ['reading', 'palette', 'font-size'] },
  ];
  return manifest.tobkiriRevision.requirements.map(r => {
    const candidates = catalog.filter(c => r.tags[r.mode === 'all' ? 'every' : 'some'](tag => c.tags.includes(tag)));
    const pack = r.prefer_pack && candidates.find(c => c.kind === 'pack');
    const selected = pack || (candidates.length === 1 ? candidates[0] : undefined);
    const reason = candidates.length === 0 ? 'missing' : candidates.length === 1 ? 'unique' : pack ? 'prefer-pack' : 'ambiguous';
    return { ...r, candidates, reason, selected: selected?.id ?? null };
  });
}
