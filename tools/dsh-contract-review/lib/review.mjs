import { isDeepStrictEqual } from 'node:util';
import { composeEntries, evaluatePluginCompatibility } from '@deepseek-ai/dsh-app-boot';
import { Config } from '@deepseek-ai/dsh-client-ui-theme';
import boot from '@deepseek-ai/dsh-app-boot/package.json' with { type: 'json' };
import theme from '@deepseek-ai/dsh-client-ui-theme/package.json' with { type: 'json' };
import include from '@deepseek-ai/cordis-plugin-include/package.json' with { type: 'json' };
import schema from '@deepseek-ai/schemastery/package.json' with { type: 'json' };
import semver from 'semver';
import versions from 'semver/package.json' with { type: 'json' };
import { digest, fields, hostNames, parse, requireThat, target } from './input.mjs';

const runtime = '0.3.0-rc.1';
const engine = { format: 'dsh-display-plan/2', boot: boot.version, theme: theme.version,
  include: include.version, schema: schema.version, semver: versions.version };
const base = [{ insert: [{ id: 'ui-theme', name: target }] }];

function effective(config) {
  const result = Config(structuredClone(config));
  return Object.fromEntries(fields.map(k => [k, result[k].get()]));
}

function compose(layers) {
  let skipped = false;
  const entries = composeEntries([base, ...layers], () => { skipped = true; });
  requireThat(!skipped && entries.length === 1 && entries[0].name === target &&
    entries[0].id === 'ui-theme', 'unexpected-composition');
  return entries[0];
}

// At boot, profile, home and launcher patches come after all bundles. Config
// replaces the whole object; disabled is a separate key with its own last writer.
function inspectLater({ layers, later }, failures) {
  if (!later.length) return null;
  const config = later.findLast(x => Object.hasOwn(x.row, 'config'));
  const disabled = later.findLast(x => Object.hasOwn(x.row, 'disabled'));
  const row = compose([...layers.map(x => x.patch), later.map(x => x.row)]);
  requireThat(row.disabled === disabled?.row.disabled &&
    isDeepStrictEqual(row.config, config ? config.row.config : layers.at(-1).config), 'unexpected-composition');
  for (const patch of later) {
    if (!Object.hasOwn(patch.row, 'config')) continue;
    try { effective(patch.row.config); }
    catch { failures.push({ code: 'invalid-later-config', source: patch.source }); }
  }
  // Even if a later object happens to equal one option, that bundle does not
  // own the value. Do not offer a masked repair or a way around a disabled row.
  const projectedConfig = failures.length || row.disabled ? null : effective(row.config);
  if (config) failures.push({ code: 'later-config-replaces-bundle', source: config.source });
  if (row.disabled) failures.push({ code: 'theme-disabled', source: disabled.source });
  return { order: later.map(x => x.source), configSource: config?.source ?? null,
    disabledSource: disabled?.source ?? null, disabled: !!row.disabled, projectedConfig };
}

function diagnose(layers) {
  const failures = [], dependencies = [];
  for (const { manifest, config } of layers) {
    const owner = manifest.name;
    if (evaluatePluginCompatibility(manifest, {}, runtime)) failures.push({ code: 'incompatible-dsh', owner });
    try { effective(config); }
    catch { failures.push({ code: 'invalid-official-config', owner }); }
    for (const [id, range] of Object.entries(manifest.peerDependencies ?? {}).sort()) {
      const actual = hostNames.has(id) ? runtime : layers.find(x => x.source.id === id).source.version;
      const matches = semver.satisfies(actual, range, { includePrerelease: hostNames.has(id) });
      dependencies.push({ owner, peer: id, range, actual, matches });
      // Our independent static check is stricter: even when engines.dsh
      // takes precedence, don't propose something with an unsatisfied peer.
      if (!matches) failures.push({ code: 'incompatible-peer', owner, peer: id });
    }
  }
  return { failures, dependencies };
}

function inspectFields(layers, current) {
  return fields.flatMap(field => {
    const claims = layers.filter(x => Object.hasOwn(x.config, field))
      .map(x => ({ id: x.source.id, value: x.config[field] }));
    if (!claims.length) return [];
    const reason = !Object.hasOwn(current, field) ? 'removed-by-later-config'
      : new Set(claims.map(c => c.value)).size > 1 ? 'different-values' : 'uncontested';
    return [{ field, claims, reason }];
  });
}

function references(layers, step, value) {
  return layers.map(({ source }) => {
    const advice = source.guide.preference;
    const claim = step.claims.find(c => c.id === advice);
    const disposition = !advice ? 'no-structured-advice' : !claim ? 'no-claim-for-field'
      : step.reason !== 'different-values' ? 'preserve-uncontested'
      : claim.value === value ? 'matches-option' : 'different-option';
    return { ...source, disposition };
  });
}

// A proposal has no entrypoint, install scripts, capabilities or file access.
// Its only effect in the in-memory dry run may be one literal config override.
function propose(snapshot, collisionId, claims, preferred, before) {
  const { layers, inputSha256 } = snapshot;
  const config = {}, steps = [];
  for (const item of claims) {
    const claim = item.claims.find(c => c.id === preferred) ?? item.claims[0];
    requireThat(item.reason !== 'different-values' || claim.id === preferred, 'invalid-choice');
    config[item.field] = claim.value;
    steps.push({ field: item.field, reason: item.reason, previous: before[item.field],
      proposed: claim.value, source: claim.id, references: references(layers, item, claim.value) });
  }
  const peers = Object.fromEntries(layers.map(x => [x.source.id, x.source.version]));
  const name = 'tobkiri-review-' + digest([collisionId, config]).slice(0, 16);
  const manifest = { name, version: '0.0.1', private: true, engines: { dsh: runtime },
    peerDependencies: peers, dsh: { manifestVersion: 1, bundle: { patch: 'cordis.patch.yml' } } };
  const patch = [{ id: 'ui-theme', name: target, config }];
  const { config: composed, disabled } = compose([...layers.map(x => x.patch), patch, snapshot.later.map(x => x.row)]);
  const after = effective(composed);
  requireThat(!evaluatePluginCompatibility(manifest, {}, runtime) &&
    Object.entries(peers).every(([id, v]) => layers.some(x => x.source.id === id && x.source.version === v)) &&
    !disabled && !Object.hasOwn(peers, name) && isDeepStrictEqual(config, composed) &&
    fields.every(k => after[k] === (config[k] ?? before[k])), 'dry-run-failed');
  const bundle = { id: name, version: manifest.version, peers, requiresDsh: runtime,
    after: layers.map(x => x.source.id), contract: 'ui-theme.config', config,
    declarationSha256: digest({ manifest, patch }) };
  const reviewId = digest({ engine, inputSha256, collisionId, bundle, steps, after });
  const changedFields = fields.filter(k => before[k] !== after[k]);
  return { reviewId, preferForDisputes: preferred, bundle, steps, after,
    configEffect: changedFields.length ? 'changed' : 'unchanged', changedFields, displayEffect: 'unverified',
    checks: { dshCompatibility: true, peerPins: true, officialSchema: true, projectedComposition: true,
      targetedRows: ['ui-theme'], declaredPermissionsAdded: [], codeIncluded: false, activationTested: false } };
}

export function review(bytes, pick) {
  const snapshot = parse(bytes);
  const { inputSha256, layers } = snapshot;
  // Use the exact published dependency set resolved by the confirmed rc.1 distribution.
  requireThat(engine.boot === runtime && engine.theme === runtime && engine.include === '1.2.1' && engine.semver === '7.8.6' &&
    engine.schema === '3.20.1' && snapshot.runtime === runtime, 'runtime-mismatch');
  const sources = layers.map(x => ({ ...x.source, requiresDsh: x.manifest.engines?.dsh ?? null }));
  const { failures, dependencies } = diagnose(layers);
  const report = {
    scope: 'before は指定した2宣言だけの設定値です。実環境や画面の変化は未確認。導入・承認・変更は行いません。',
    status: 'blocked', selected: null, approved: false, applied: false,
    engine, inputSha256, sources, dependencies, failures, contract: 'ui-theme.config',
    before: null, laterTheme: null, claims: [], proposals: [],
  };
  if (!failures.length) {
    const current = compose(layers.map(x => x.patch)).config;
    const before = effective(current);
    const claims = inspectFields(layers, current);
    const conflict = claims.some(c => c.reason !== 'uncontested');
    const disputed = claims.some(c => c.reason === 'different-values');
    Object.assign(report, { before, claims, laterTheme: inspectLater(snapshot, failures) });
    if (!failures.length) report.status = conflict ? 'review-required' : 'no-conflict-in-scope';
    if (conflict) {
      report.conflictId = digest({ engine, contract: report.contract, layers: sources.map(x => x.declarationSha256), claims });
      report.guidanceDisagrees = new Set(sources.map(s => s.guide.preference).filter(Boolean)).size > 1;
      if (!failures.length) {
        const choices = disputed ? sources.map(x => x.id).sort() : [null];
        report.proposals = choices.map(id => propose(snapshot, report.conflictId, claims, id, before));
      }
    }
  }
  if (pick !== undefined) {
    requireThat(report.proposals.some(p => p.reviewId === pick), 'stale-or-unknown-option');
    report.selected = pick;
    report.status = 'selected-for-review-only';
  }
  return report;
}
