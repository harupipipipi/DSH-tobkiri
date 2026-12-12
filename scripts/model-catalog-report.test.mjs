import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { markdown, report } from './model-catalog-report.mjs';

function snapshot() {
  // Same successful envelope as plugin/lib/client.js watchModels(), before
  // the 64-row quick-ask cap. No running DSH, credentials or network.
  const catalog = { ok: true, value: {
    default: { provider: 'ds', model: 'gone' },
    groups: [{ id: 'ds', name: 'Private account', models:
      ['old', 'custom', 'short', 'fast', 'fast'].map(id => ({ id, name: 'Private name' })) }],
    routableProviders: ['ds'], failures: [],
  } };
  const inventories = [{
    provider: 'ds', scope: 'sensitive-scope', checkedAt: '2026-01-01T00:00:00Z',
    source: 'endpoint', status: 'complete', manual: ['custom'],
    aliases: [{ id: 'short', target: 'fast' }],
    pages: [
      [{ id: 'new' }, { id: 'fast', contextWindow: 128, inputModalities: ['image', 'text'] }],
      [{ id: 'fast', contextWindow: 256, maxTokens: 64, inputModalities: ['text', 'image'] }],
    ],
  }];
  return { catalog, inventories };
}

test('compares exact route IDs across pages and keeps duplicate capability evidence', () => {
  const source = snapshot();
  const before = structuredClone(source);
  const [p] = report(source, true).providers;
  assert.deepEqual(source, before);
  assert.deepEqual(p.pageSizes, [2, 1]);
  assert.equal(p.catalogCount, 4);
  assert.equal(p.observedCount, 2);
  assert.deepEqual(p.missing, ['new']);
  assert.deepEqual(p.suspectedRemoved, ['old']);
  assert.deepEqual(p.manual, ['custom']);
  assert.deepEqual(p.aliases, [{ model: 'short', targets: ['fast'], state: 'listed' }]);
  assert.deepEqual(p.default, { model: 'gone', state: 'not_in_catalog' });
  assert.deepEqual(p.catalogDuplicates, ['fast']);
  assert.deepEqual(p.discoveryDuplicates, ['fast']);
  assert.deepEqual(p.capabilities.conflicts, [{ model: 'fast', field: 'contextWindow' }]);
  assert.deepEqual(p.capabilities.unknown, { contextWindow: ['new'], maxTokens: ['new'], inputModalities: ['new'] });
});

test('manual, broken, contradictory and indirect aliases never create a selectable route', () => {
  const s = snapshot();
  const get = () => report(s, true).providers[0];
  s.catalog.value.default.model = 'short';
  const item = s.inventories[0];
  item.aliases = [{ id: 'short', target: 'old' }];
  assert.equal(get().default.state, 'target_missing');
  item.aliases.push({ id: 'short', target: 'fast' });
  assert.equal(get().default.state, 'conflict');
  assert.deepEqual(get().aliases[0].targets, ['fast', 'old']);
  item.aliases = [{ id: 'short', target: 'old' }, { id: 'old', target: 'short' }];
  assert.ok(get().aliases.every(a => a.state === 'conflict'));
  s.catalog.value.default.model = 'custom';
  assert.equal(get().default.state, 'manual');
  s.catalog.value.default.provider = 'missing-route';
  assert.equal(report(s, true).providers[1].default.state, 'not_in_catalog');
});

test('a saved installed catalog is not evidence of retirement from an endpoint', () => {
  const s = snapshot();
  s.catalog = s.catalog.value;
  s.catalog.default.model = 'old';
  assert.equal(report(s, true).providers[0].default.state, 'suspected_removed');
  s.inventories[0].source = 'catalog';
  const [p] = report(s, true).providers;
  assert.equal(p.default.state, 'catalog_only');
  assert.deepEqual(p.catalogOnly, ['old']);
  assert.equal(p.suspectedRemoved, null);
});

test('failed or partial discovery never becomes a successful empty inventory', () => {
  for (const status of ['auth_error', 'timeout', 'network_error', 'rate_limited', 'schema_error', 'partial']) {
    const s = snapshot();
    s.catalog.value.default.model = 'fast';
    s.inventories[0].status = status; // even with prior pages present
    const result = report(s, true);
    const [p] = result.providers;
    assert.equal(p.status, status);
    assert.equal(p.catalogCount, 4);
    assert.equal(p.default.state, 'unverified');
    assert.equal(p.observedCount, status === 'partial' ? 2 : null);
    assert.equal(p.missing, null);
    assert.equal(p.suspectedRemoved, null);
    assert.match(markdown(result), status === 'partial' ? /取得範囲: 一部/ : /取得範囲: 未取得/);
  }
});

test('provider lookup failures isolate comparisons, even with identical model IDs', () => {
  const s = snapshot();
  const c = s.catalog.value;
  c.groups.push({ id: 'a', models: [{ id: 'new' }] });
  c.failures.push({ id: 'b', message: 'sensitive-message' });
  c.default = { provider: 'b', model: 'new' };
  s.inventories.push({ ...s.inventories[0], provider: 'b' });
  const result = report(s, true);
  const [a, b, ds] = result.providers;
  assert.deepEqual(result.providers.map(p => p.provider), ['a', 'b', 'ds']);
  assert.equal(a.status, 'not_requested');
  assert.equal(b.catalogCount, null);
  assert.equal(b.default.state, 'unverified');
  assert.equal(b.missing, null);
  assert.deepEqual(ds.missing, ['new']);
  assert.doesNotMatch(JSON.stringify(result) + markdown(result), /sensitive-message/);
});

test('pre-cap catalog and explicit zero-result page are distinct from missing data', () => {
  const s = snapshot();
  s.catalog.value.groups[0].models = Array.from({ length: 90 }, (_, i) => ({ id: 'entry-' + i }));
  s.catalog.value.default.model = 'entry-89';
  s.inventories[0].pages = [[]];
  const [p] = report(s, true).providers;
  assert.equal(p.observedCount, 0);
  assert.equal(p.catalogCount, 90);
  assert.equal(p.default.state, 'suspected_removed');
  assert.equal(p.suspectedRemoved.length, 90);
});

test('rejects malformed/ambiguous snapshots rather than inventing coverage', () => {
  for (const patch of [{ pages: [] }, { pages: [[{}]] }, { pages: [{ has_more: true }] },
    { status: 'success' }, { checkedAt: '2025-02-29T00:00:00Z' }, { source: 'do-not-echo' }]) {
    const s = snapshot();
    Object.assign(s.inventories[0], patch);
    assert.throws(() => report(s));
  }
  const s = snapshot();
  s.inventories.push(s.inventories[0]);
  assert.throws(() => report(s));
  assert.throws(() => report({ catalog: { ok: false }, inventories: [] }));
});

test('actual CLI: stable private reports, no input replacement or raw error text', t => {
  const dir = mkdtempSync(join(tmpdir(), 'catalog-report-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('./model-catalog-report.mjs', import.meta.url));
  const input = join(dir, 'snapshot.json');
  const run = (out, tz, ...opts) => spawnSync(process.execPath, [script, ...opts, input, join(dir, out)],
    { encoding: 'utf8', env: { TZ: tz } });
  const s = snapshot();
  s.inventories[0].headers = { Authorization: 'sensitive-header' };
  s.inventories[0].pages[0].push({ id: 'sensitive@example.invalid', account: 'sensitive-owner' });
  const raw = JSON.stringify(s);
  writeFileSync(input, raw);
  assert.equal(run('a', 'UTC').status, 0);
  assert.equal(run('b', 'Asia/Tokyo').status, 0);
  assert.equal(run('local', 'UTC', '--local-ids').status, 0);
  for (const file of ['report.json', 'report.md']) {
    const read = d => readFileSync(join(dir, d, file), 'utf8');
    assert.equal(read('a'), read('b'));
    assert.doesNotMatch(read('a'), /custom|short|fast|gone/);
    assert.match(read('local'), /gone/);
    assert.doesNotMatch(read('a') + read('local'), /sensitive|Private/);
  }
  assert.equal(run('a', 'UTC').status, 1);
  assert.equal(run('snapshot.json', 'UTC').status, 1);
  assert.equal(readFileSync(input, 'utf8'), raw);
  writeFileSync(input, '{sensitive-json}');
  const bad = run('bad', 'UTC');
  assert.equal(bad.status, 1);
  assert.doesNotMatch(bad.stderr + bad.stdout, /sensitive/);
  assert.ok(!existsSync(join(dir, 'bad')));
});
