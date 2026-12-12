// Read-only comparison of saved DSH modelCatalog and discovery results.
// See docs/model-catalog-report.md for the input envelope and trust boundary.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function check(condition) {
  if (!condition) throw new Error('Invalid catalog snapshot');
}

function id(value) {
  check(typeof value === 'string' && value.trim().length > 0);
  return value; // DSH selects the exact (provider, model) pair.
}

function append(index, key, value) {
  if (!index.has(key)) index.set(key, []);
  index.get(key).push(value);
}

function byId(rows) {
  const index = new Map();
  for (const row of rows) append(index, id(row.id), row);
  return index;
}

function duplicates(index) {
  return [...index.keys()].filter(key => index.get(key).length > 1).sort();
}

// Only compare fields LlmDiscoveredModel actually carries. Absence isn't false;
// a later page can supply a value, but cannot silently replace an earlier one.
function capabilities(models, label) {
  const unknown = { contextWindow: [], maxTokens: [], inputModalities: [] };
  const conflicts = [];
  for (const key of [...models.keys()].sort()) {
    for (const field of Object.keys(unknown)) {
      const values = new Set();
      for (const row of models.get(key)) {
        const v = row[field];
        if (field === 'inputModalities') {
          if (Array.isArray(v) && v.length && v.every(x => typeof x === 'string' && x.trim())) {
            values.add(JSON.stringify([...new Set(v)].sort()));
          }
        } else if (Number.isSafeInteger(v) && v > 0) values.add(v);
      }
      if (!values.size) unknown[field].push(label(key));
      if (values.size > 1) conflicts.push({ model: label(key), field });
    }
  }
  return { unknown, conflicts };
}

const statuses = ['complete', 'partial', 'auth_error', 'timeout', 'network_error',
  'rate_limited', 'schema_error', 'not_requested'];

function validateInventory(item) {
  id(item.provider);
  id(item.scope);
  check(['endpoint', 'catalog'].includes(item.source) && statuses.includes(item.status));
  check(typeof item.checkedAt === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(item.checkedAt));
  const timestamp = item.checkedAt.includes('.') ? item.checkedAt : item.checkedAt.replace('Z', '.000Z');
  check(new Date(timestamp).toISOString() === timestamp);
  check(Array.isArray(item.pages) && item.pages.every(Array.isArray));
  check(item.status !== 'complete' || item.pages.length > 0);
  check(Array.isArray(item.manual ?? []) && Array.isArray(item.aliases ?? []));
}

function compare(provider, group, failed, selection, inventory, label) {
  const { status = 'not_requested', source = null, checkedAt = null, pages = [] } = inventory ?? {};
  const complete = status === 'complete';
  const observed = complete || status === 'partial';
  const catalog = byId(group.flatMap(g => g.models));
  const models = byId(observed ? pages.flat() : []);
  const manual = new Set((inventory?.manual ?? []).map(id));
  const aliases = new Map();
  for (const row of inventory?.aliases ?? []) append(aliases, id(row.id), id(row.target));

  // An alias is an annotation of a visible route, not a way to invent one.
  // Only one-hop aliases are supported; don't guess a resolution for cycles.
  function reference(key) {
    const targets = new Set(aliases.get(key));
    const [target] = targets;
    if (targets.size > 1 || aliases.has(target) || (target && manual.has(key))) return 'conflict';
    if (failed) return 'unverified';
    if (!catalog.has(key)) return 'not_in_catalog';
    if (manual.has(key)) return 'manual';
    if (!complete) return 'unverified';
    if (target) return models.has(target) ? 'listed' : 'target_missing';
    if (models.has(key)) return 'listed';
    return source === 'endpoint' ? 'suspected_removed' : 'catalog_only';
  }

  const chosen = selection?.provider === provider ? selection.model : null;
  const visible = [...catalog.keys()].sort();
  // Neither an incomplete page set nor a failed group is an empty catalog.
  const comparable = complete && !failed;
  const absent = comparable ? visible.filter(key =>
    !models.has(key) && !manual.has(key) && !aliases.has(key)).map(label) : null;
  return {
    provider: label(provider),
    scope: inventory ? digest(inventory.scope) : null,
    source, checkedAt, status, pageSizes: pages.map(page => page.length),
    catalogCount: failed ? null : catalog.size,
    observedCount: observed ? models.size : null,
    default: chosen === null ? null : { model: label(chosen), state: reference(chosen) },
    missing: comparable ? [...models.keys()].sort().filter(key => !catalog.has(key)).map(label) : null,
    suspectedRemoved: source === 'endpoint' ? absent : null,
    catalogOnly: source === 'catalog' ? absent : null,
    manual: [...manual].sort().map(label),
    aliases: [...aliases.keys()].sort().map(key => ({
      model: label(key), targets: [...new Set(aliases.get(key))].sort().map(label), state: reference(key),
    })),
    catalogDuplicates: failed ? null : duplicates(catalog).map(label),
    discoveryDuplicates: observed ? duplicates(models).map(label) : null,
    capabilities: observed ? capabilities(models, label) : null,
  };
}

function digest(value) {
  return 'sha256:' + createHash('sha256').update(value).digest('hex').slice(0, 16);
}

export function report({ catalog, inventories }, localIds = false) {
  // Accept either the successful RPC response or its value, never its error
  // payload. The quick-ask signal is capped at 64 rows and isn't a catalog.
  if (catalog.ok !== undefined) {
    check(catalog.ok === true);
    catalog = catalog.value;
  }
  check(Array.isArray(catalog.groups) && Array.isArray(catalog.failures) && Array.isArray(inventories));
  for (const group of catalog.groups) check(Array.isArray(group.models));
  const groups = byId(catalog.groups);
  const failures = byId(catalog.failures);
  const providers = new Set([...groups.keys(), ...failures.keys()]);
  if (catalog.default != null) {
    providers.add(id(catalog.default.provider));
    id(catalog.default.model);
  }
  const sources = new Map();
  for (const item of inventories) {
    validateInventory(item);
    check(!sources.has(item.provider)); // one connection per route per snapshot
    providers.add(item.provider);
    sources.set(item.provider, item);
  }

  // Keep account names, base URLs, error bodies, headers and other arbitrary
  // metadata out of both files. Even route/model IDs can be private.
  function label(value) {
    if (localIds && /^[a-zA-Z0-9][\w./:+-]{0,199}$/.test(value)
      && !value.includes('://') && !/^sk-/i.test(value)) return value;
    return digest(value);
  }
  return {
    version: 1,
    identifiers: localIds ? 'local' : 'hashed',
    providers: [...providers].sort().map(provider => compare(provider, groups.get(provider) ?? [],
      failures.has(provider), catalog.default, sources.get(provider), label)),
  };
}

export function markdown(result) {
  const lines = ['# モデル一覧の照合（保存済みデータ）', '', 'ID: ' + result.identifiers];
  const list = values => values === null ? '判定保留' : values.map(v => '`' + v + '`').join('、') || 'なし';
  for (const p of result.providers) {
    const status = p.status === 'complete' ? '全件' : p.status === 'partial' ? '一部' : '未取得';
    lines.push('', '## `' + p.provider + '`', '',
      '- 接続先: ' + (p.scope ?? '不明') + ' / 出典: ' + (p.source ?? 'なし') + ' / 確認時刻: ' + (p.checkedAt ?? '不明'),
      '- 取得範囲: ' + status + ' (' + p.status + ') / ページ別件数: ' + (p.pageSizes.join(', ') || 'なし'),
      '- 設定: ' + (p.catalogCount ?? '未取得') + ' / 取得済み: ' + (p.observedCount ?? '未取得') + '（重複を除く）',
      '- 既定値: ' + (p.default ? '`' + p.default.model + '` (' + p.default.state + ')' : 'なし'),
      '- 設定にない候補: ' + list(p.missing),
      '- 手動登録: ' + list(p.manual),
      '- 設定の重複: ' + list(p.catalogDuplicates),
      '- 取得結果の重複: ' + list(p.discoveryDuplicates));
    if (p.source === 'endpoint') lines.push('- 提供終了の疑い: ' + list(p.suspectedRemoved));
    if (p.source === 'catalog') lines.push('- 設定にのみ存在: ' + list(p.catalogOnly));
    for (const a of p.aliases) lines.push('- 別名 `' + a.model + '` → ' + list(a.targets) + ' (' + a.state + ')');
    if (p.capabilities) {
      for (const [field, models] of Object.entries(p.capabilities.unknown)) {
        lines.push('- ' + field + ' 不明: ' + list(models));
      }
      for (const issue of p.capabilities.conflicts) lines.push('- 能力の矛盾: `' + issue.model + '` / ' + issue.field);
    }
  }
  return lines.join('\n') + '\n';
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const local = args[0] === '--local-ids';
  if (local) args.shift();
  const usage = 'node scripts/model-catalog-report.mjs [--local-ids] SNAPSHOT.json NEW_DIRECTORY';
  if (args.length !== 2 || args[0].startsWith('-')) {
    console.error(usage);
    process.exitCode = args[0] === '--help' ? 0 : 2;
  } else {
    const [input, dir] = args;
    try {
      const data = report(JSON.parse(readFileSync(input, 'utf8')), local);
      const md = markdown(data);
      // A new directory and exclusive writes prevent replacing an input, a
      // previously saved report or a provider's settings, even by accident.
      mkdirSync(dir, { mode: 0o700 });
      const options = { flag: 'wx', mode: 0o600 };
      writeFileSync(join(dir, 'report.json'), JSON.stringify(data, null, 2) + '\n', options);
      writeFileSync(join(dir, 'report.md'), md, options);
    } catch (error) {
      // JSON.parse errors can include parts of the raw response.
      console.error(error.code === 'EEXIST' ? 'Output already exists.' :
        'Cannot read the snapshot or create the report. See docs/model-catalog-report.md.');
      process.exitCode = 1;
    }
  }
}
