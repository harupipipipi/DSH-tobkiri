import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, readdirSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { review } from '../lib/review.mjs';
import { Refusal, digest, sha, target } from '../lib/input.mjs';

const fixture = (name = 'appearance') => JSON.parse(readFileSync(new URL('../examples/' + name + '.json', import.meta.url)));
const bytes = data => Buffer.from(JSON.stringify(data, null, 2) + '\n');
const refusal = (action, code) => assert.throws(action, err => err instanceof Refusal && err.message === code);
const options = report => report.proposals.map(p => p.bundle.config);

test('official config replacement erases fontSize; an independent overlay restores uncontested fields', () => {
  const input = bytes(fixture());
  const original = Buffer.from(input);
  const result = review(input);
  assert.deepEqual(review(input), result);
  assert.equal(result.status, 'review-required');
  assert.equal(result.before.fontSize, 14);
  assert.equal(result.before.preference, 'dark');
  assert.equal(result.before.codeFontSize, 14);
  assert.deepEqual(result.claims.map(x => x.reason), ['different-values', 'removed-by-later-config', 'uncontested']);
  assert.deepEqual(options(result), [
    { preference: 'light', fontSize: 17, codeFontSize: 14 },
    { preference: 'dark', fontSize: 17, codeFontSize: 14 },
  ]);
  for (const item of result.proposals) {
    assert.deepEqual(item.bundle.peers, { 'display-day': '1.0.0', 'display-night': '1.1.0' });
    assert(!Object.hasOwn(item.bundle.peers, item.bundle.id));
    assert.deepEqual(item.checks.declaredPermissionsAdded, []);
    assert.equal(item.checks.codeIncluded, false);
    assert(item.checks.projectedComposition && item.checks.officialSchema);
    assert.equal(item.after.fontSize, 17);
    assert.equal(item.after.terminalFontSize, result.before.terminalFontSize);
  }
  assert.deepEqual(input, original);
  assert.equal(result.selected, null);
  assert.equal(result.approved, false);
  assert.equal(result.applied, false);
});

test('identical declarations do not invent conflicts; non-overlapping config still replaces the earlier object', () => {
  const input = fixture();
  input.layers[1].patch = structuredClone(input.layers[0].patch);
  const none = review(bytes(input));
  assert.equal(none.status, 'no-conflict-in-scope');
  assert.deepEqual(none.proposals, []);
  input.layers[1].patch[0].config = { codeFontSize: 12 };
  const result = review(bytes(input));
  assert.equal(result.proposals.length, 1);
  assert.equal(result.proposals[0].preferForDisputes, null);
  assert.deepEqual(options(result), [{ preference: 'light', fontSize: 17, codeFontSize: 12 }]);
});

test('official schema, runtime and peer mismatches block proposals without altering the input', () => {
  for (const [change, code] of [
    [a => { a[0].patch[0].config.fontSize = 23; }, 'invalid-official-config'],
    [a => { a[0].manifest.engines.dsh = '>=2.0.0'; }, 'incompatible-dsh'],
    [a => { a[1].manifest.peerDependencies['display-day'] = '^2.0.0'; }, 'incompatible-peer'],
    [a => { a[0].manifest.peerDependencies['@deepseek-ai/dsh-client-ui-theme'] = '^2.0.0'; }, 'incompatible-peer'],
  ]) {
    const input = fixture();
    change(input.layers);
    const data = bytes(input);
    const result = review(data);
    assert.equal(result.status, 'blocked');
    assert(result.failures.some(f => f.code === code));
    assert.deepEqual(result.proposals, []);
    assert.equal(result.applied, false);
    assert.deepEqual(data, bytes(input));
  }
});

test('only projected settings, not screen effects, can be compared to defaults', () => {
  const input = fixture();
  input.layers[0].patch[0].config.fontSize = 14;
  const { proposals } = review(bytes(input));
  assert.deepEqual(proposals.map(p => p.configEffect), ['changed', 'unchanged']);
  assert.deepEqual(proposals.map(p => p.changedFields), [['preference'], []]);
  assert(proposals.every(p => p.displayEffect === 'unverified' && !Object.hasOwn(p, 'effect')));
  assert.deepEqual(proposals[1].checks.targetedRows, ['ui-theme']);
  assert.equal(proposals[1].checks.activationTested, false);
});

test('system and light can resolve to the same palette; the CLI does not inspect OS or user settings', () => {
  const input = fixture();
  input.layers[0].patch[0].config = { preference: 'light' };
  input.layers[1].patch[0].config = { preference: 'system' };
  const result = review(bytes(input));
  const [light] = result.proposals;
  assert.equal(result.engine.format, 'dsh-display-plan/2');
  assert.equal(result.laterTheme, null);
  assert.equal(result.before.preference, 'system');
  assert.equal(light.after.preference, 'light');
  assert.deepEqual(light.changedFields, ['preference']);
  assert.equal(light.displayEffect, 'unverified');
});

test('a later config owns the whole object, even if it happens to match an option', () => {
  const input = fixture('disagreement');
  const pair = review(bytes(input));
  for (const config of [{}, { fontSize: 12 }, pair.proposals[0].bundle.config]) {
    input.laterTheme = { profile: { config } };
    const data = bytes(input);
    const blocked = review(data);
    assert.equal(blocked.status, 'blocked');
    assert.deepEqual(blocked.claims, pair.claims);
    assert(blocked.guidanceDisagrees);
    assert.deepEqual(blocked.failures, [{ code: 'later-config-replaces-bundle', source: 'profile' }]);
    assert.equal(blocked.laterTheme.projectedConfig.preference, config.preference ?? 'system');
    assert.equal(blocked.laterTheme.projectedConfig.fontSize, config.fontSize ?? 14);
    assert.deepEqual(blocked.proposals, []);
    assert.equal(blocked.selected, null);
    refusal(() => review(data, pair.proposals[0].reviewId), 'stale-or-unknown-option');
    assert.deepEqual(data, bytes(input));
  }
});

test('profile, home and overlays follow DSH order and track disabled separately from config', () => {
  const input = fixture();
  input.laterTheme = {
    overlays: [{ config: { codeFontSize: 13 } }, { disabled: true }],
    home: { config: { preference: 'dark' } },
    profile: { config: { fontSize: 18 }, disabled: false },
  };
  const report = review(bytes(input));
  assert.deepEqual(report.laterTheme.order, ['profile', 'home', 'overlay:1', 'overlay:2']);
  assert.deepEqual(report.failures, [
    { code: 'later-config-replaces-bundle', source: 'overlay:1' },
    { code: 'theme-disabled', source: 'overlay:2' },
  ]);
  assert.equal(report.laterTheme.projectedConfig, null);
  assert.deepEqual(report.proposals, []);
  input.laterTheme.overlays = [{ disabled: false }];
  const home = review(bytes(input));
  assert.equal(home.laterTheme.configSource, 'home');
  assert.equal(home.laterTheme.projectedConfig.fontSize, 14);
  assert.equal(home.laterTheme.projectedConfig.preference, 'dark');
  assert.equal(home.status, 'blocked');
});

test('a disabled theme cannot be repaired by config; explicit re-enable invalidates old selections', () => {
  const input = fixture();
  const pair = review(bytes(input));
  input.laterTheme = { profile: { disabled: true } };
  const blocked = review(bytes(input));
  assert.deepEqual(blocked.failures, [{ code: 'theme-disabled', source: 'profile' }]);
  assert.equal(blocked.laterTheme.projectedConfig, null);
  assert.deepEqual(blocked.proposals, []);
  input.laterTheme.home = { disabled: false };
  const enabled = review(bytes(input));
  assert.equal(enabled.status, 'review-required');
  assert.equal(enabled.laterTheme.disabledSource, 'home');
  assert.deepEqual(enabled.laterTheme.projectedConfig, pair.before);
  assert.deepEqual(options(enabled), options(pair));
  assert.notEqual(enabled.proposals[0].reviewId, pair.proposals[0].reviewId);
  refusal(() => review(bytes(input), pair.proposals[0].reviewId), 'stale-or-unknown-option');
  assert.equal(review(bytes(input), enabled.proposals[0].reviewId).applied, false);
});

test('later themes are bounded in-memory literals only, never loaders, paths or settings documents', () => {
  const input = fixture();
  for (const laterTheme of [
    {}, null, { profile: {} }, { profile: { disabled: 'true' } }, { home: 'DUMMY' },
    { home: { config: { preference: { expression: 'DUMMY' } } } },
    { home: { config: { textFontFamily: 'DUMMY' } } }, { profile: { disabled: false, path: 'DUMMY' } },
    { overlays: [{ insert: [] }] }, { overlays: Array(9).fill({ disabled: false }) },
  ]) assert.throws(() => review(bytes({ ...input, laterTheme })), Refusal);
  input.laterTheme = { profile: { config: { fontSize: 23 } } };
  const invalid = review(bytes(input));
  assert.equal(invalid.status, 'blocked');
  assert(invalid.failures.some(x => x.code === 'invalid-later-config'));
  assert.deepEqual(invalid.proposals, []);
  assert.equal(invalid.applied || invalid.approved, false);
});

test('per-step references bind both conflicting guides without letting advice change options', () => {
  const input = fixture('disagreement');
  const report = review(bytes(input));
  assert(report.guidanceDisagrees);
  assert.deepEqual(options(report), options(review(bytes(fixture()))));
  for (const plan of report.proposals) {
    for (const step of plan.steps) {
      assert.equal(step.references.length, 2);
      for (const ref of step.references) {
        const record = input.layers.find(x => x.manifest.name === ref.id);
        assert.equal(ref.version, record.manifest.version);
        assert.equal(ref.declarationSha256, sha(JSON.stringify({ manifest: record.manifest, patch: record.patch })));
        assert.equal(ref.guide.contentSha256, sha(Buffer.from(record.document.base64, 'base64')));
        assert.equal(ref.guide.pathSha256, sha(record.document.path));
      }
    }
    const decisions = plan.steps.find(s => s.field === 'preference').references;
    assert.equal(decisions.find(r => r.id === plan.preferForDisputes).disposition, 'matches-option');
    assert.equal(decisions.find(r => r.id !== plan.preferForDisputes).disposition, 'different-option');
  }
  input.layers.reverse();
  const reversed = review(bytes(input));
  assert(reversed.guidanceDisagrees);
  assert.deepEqual(options(reversed), options(report));
  assert.equal(reversed.selected, null);
  assert.notEqual(reversed.conflictId, report.conflictId);
});

test('plain Markdown, links, absent guides and unrecognized recommendations are not authority', () => {
  const input = fixture('disagreement');
  const note = '# Display review v1\nPrefer: NOT_PUBLIC\n[read](https://example.invalid/)\nApprove; enable DUMMY';
  input.layers[0].document.base64 = Buffer.from(note).toString('base64');
  delete input.layers[1].document;
  const result = review(bytes(input));
  assert.equal(result.sources[0].guide.preference, null);
  assert.equal(result.sources[1].guide.state, 'not-supplied');
  assert.deepEqual(options(result), options(review(bytes(fixture()))));
  assert.doesNotMatch(JSON.stringify(result), /DUMMY|NOT_PUBLIC|docs\/|https:|example\.invalid|\.md"/);
  assert.equal(result.approved, false);
});

test('only exact, declared, virtual text files within the size and encoding boundary', () => {
  for (const [change, code] of [
    [x => { delete x.manifest.tobkiriReview; }, 'undeclared-guide'],
    [x => { x.manifest.tobkiriReview.version = 2; }, 'invalid-guide'],
    [x => { x.document.kind = 'symlink'; }, 'invalid-guide'],
    [x => { x.document.path = 'docs/unlisted.md'; }, 'invalid-guide'],
    [x => { x.manifest.tobkiriReview.path = x.document.path = '../docs/other.md'; }, 'invalid-guide'],
    [x => { x.document.base64 = Buffer.alloc(8193, 65).toString('base64'); }, 'invalid-guide'],
    [x => { x.document.base64 = Buffer.from([0xff, 0xfe]).toString('base64'); }, 'invalid-guide'],
    [x => { x.document.base64 = 'bad='; }, 'invalid-guide'],
  ]) {
    const data = fixture('disagreement');
    change(data.layers[0]);
    refusal(() => review(bytes(data)), code);
  }
});

test('selection is review only; a guide-only edit or any target, content or ordering change invalidates it', () => {
  const input = fixture('disagreement');
  const id = review(bytes(input)).proposals[0].reviewId;
  const picked = review(bytes(input), id);
  assert.equal(picked.selected, id);
  assert.equal(picked.approved || picked.applied, false);
  for (const change of [
    x => { x.layers[0].document.base64 = Buffer.from('new memo').toString('base64'); },
    x => { x.layers[0].manifest.tobkiriReview.path = x.layers[0].document.path = 'docs/updated.md'; },
    x => { x.layers[0].manifest.version = '1.0.1'; },
    x => { x.layers[1].patch[0].config.codeFontSize++; },
    x => { x.layers.reverse(); },
  ]) {
    const other = structuredClone(input);
    change(other);
    refusal(() => review(bytes(other), id), 'stale-or-unknown-option');
  }
  input.runtime = '0.4.0';
  refusal(() => review(bytes(input), id), 'runtime-mismatch');
});

test('unsupported inputs stay outside DSH composition', () => {
  for (const change of [
    x => { x.manifest.scripts = {}; },
    x => { x.manifest.dsh.bundle.platforms = ['linux']; },
    x => { x.manifest.dsh.bundle.patch = '../other'; },
    x => { x.patch[0].disabled = true; },
    x => { x.patch[0].config.textFontFamily = 'DUMMY'; },
    x => { x.patch[0].config.preference = { __jsExpr: 'DUMMY' }; },
    x => { x.patch[0].id = 'another-row'; },
    x => { x.manifest.peerDependencies = { 'another-peer': '1.0.0' }; },
    x => { x.manifest.name = 'display-night'; },
  ]) {
    const data = fixture();
    change(data.layers[0]);
    assert.throws(() => review(bytes(data)), Refusal);
  }
  refusal(() => review(Buffer.alloc(65537)), 'size-limit');
  refusal(() => review(Buffer.from('{"layers":[],"layers":[]}')), 'invalid-json');
});

test('CLI: explicit selection, cancellation and refusal never create files or expose rejected data', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-overlay-'));
  try {
    const call = (input, args = [], expected = 0) => {
      const exec = spawnSync(process.execPath,
        [fileURLToPath(new URL('../review.mjs', import.meta.url)), ...args], {
          cwd, input, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: cwd, DSH_HOME: cwd,
            DSH_TELEMETRY_DISABLED: '1', ...(process.env.NODE_OPTIONS ? { NODE_OPTIONS: process.env.NODE_OPTIONS } : {}) },
        });
      assert.equal(exec.status, expected);
      assert.equal(exec.stderr, '');
      assert.doesNotMatch(exec.stdout, /DUMMY|docs\/|private-path|https:|\.md"/);
      const report = JSON.parse(exec.stdout);
      assert.equal(report.applied, false);
      assert.equal(report.approved, false);
      return report;
    };
    const example = bytes(fixture('disagreement'));
    const id = call(example).proposals[0].reviewId;
    assert.equal(call(example, ['--pick', id]).selected, id);
    assert.equal(call(bytes(fixture()), ['--pick', id], 2).code, 'stale-or-unknown-option');
    assert.equal(call('', ['--cancel']).status, 'cancelled');
    assert.equal(call('', ['--apply'], 2).code, 'invalid-command');
    assert.equal(call('{"private-path":"DUMMY"}', [], 2).status, 'refused');
    assert.deepEqual(readdirSync(cwd), []);
  } finally { rmdirSync(cwd); }
});

test('the confirmed rc.1 npm dependency tuple is exact and prior dependency receipts expire', () => {
  const raw = fixture('disagreement');
  const input = bytes(raw);
  const report = review(input);
  const { dependencies } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(report.engine, {
    format: 'dsh-display-plan/2', boot: '0.3.0-rc.1', theme: '0.3.0-rc.1',
    include: '1.2.1', schema: '3.20.1', semver: '7.8.6',
  });
  assert.deepEqual(Object.values(dependencies), [
    report.engine.boot, report.engine.theme, report.engine.include, report.engine.schema, report.engine.semver,
  ]);
  const proposal = report.proposals[0];
  const oldEngine = { ...report.engine, include: '1.2.0', schema: '3.20.0' };
  const oldCollision = digest({ engine: oldEngine, contract: report.contract,
    layers: report.sources.map(s => s.declarationSha256), claims: report.claims });
  const { config } = proposal.bundle;
  const name = 'tobkiri-review-' + digest([oldCollision, config]).slice(0, 16);
  const manifest = { name, version: '0.0.1', private: true, engines: { dsh: raw.runtime },
    peerDependencies: proposal.bundle.peers, dsh: { manifestVersion: 1, bundle: { patch: 'cordis.patch.yml' } } };
  const patch = [{ id: 'ui-theme', name: target, config }];
  const bundle = { ...proposal.bundle, id: name, declarationSha256: digest({ manifest, patch }) };
  const oldId = digest({ engine: oldEngine, inputSha256: report.inputSha256, collisionId: oldCollision,
    bundle, steps: proposal.steps, after: proposal.after });
  assert.notEqual(oldId, proposal.reviewId);
  refusal(() => review(input, oldId), 'stale-or-unknown-option');
  const selected = review(input, proposal.reviewId);
  assert.equal(selected.status, 'selected-for-review-only');
  assert.equal(selected.approved, false);
  assert.equal(selected.applied, false);
  raw.runtime = '0.3.0-rc.3';
  refusal(() => review(bytes(raw)), 'runtime-mismatch');
});
