import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { stringifyEntryYaml } from '@deepseek-ai/cordis-plugin-include';
import AgentPreset from '@deepseek-ai/dsh-agent-preset';
import { entryListProblem } from '@deepseek-ai/dsh-agent-preset-registry';
import { Config as Persona } from '@deepseek-ai/dsh-persona';
import { Config as FileTools } from '@deepseek-ai/dsh-tool-fs';
import { Config as SkillTools } from '@deepseek-ai/dsh-tool-skill';
import { isSkillName } from '@deepseek-ai/dsh-skill';
import { candidate, check, conflict, describe, digest, fields, id, personal, presetModule, Refusal } from './check.js';

export const inject = ['connection', 'configEditor', 'agentPresets'];
// Cordis 4.2 FiberState is a TypeScript const enum, not a runtime export.
const ACTIVE = 2;

// Only call the stock pure schemas. Registering a draft would load plugins
// immediately, mutate the roster and potentially run arbitrary Host code.
function schemas(config) {
  AgentPreset.Config(structuredClone(config));
  check(entryListProblem(config.plugins) === undefined);
  for (const row of config.plugins) {
    const data = structuredClone(row.config ?? {});
    switch (row.name) {
      case '@deepseek-ai/dsh-persona': Persona(data); break;
      case '@deepseek-ai/dsh-tool-fs': FileTools(data); break;
      case '@deepseek-ai/dsh-tool-skill':
        check(SkillTools(data).excludedSkills.every(isSkillName));
        break;
      default: check(false);
    }
  }
}

// configuration() returns detached values, but the Loader entry and fiber
// identify the observed owner. Keep only weak references and digests; never
// return a profile path, or keep a retired definition alive for a receipt.
const generations = new WeakMap();
function localRows(ctx, roster) {
  const previous = generations.get(ctx);
  const current = new Map();
  generations.set(ctx, current);
  const owner = ctx.configEditor.documentPath;
  if (typeof owner !== 'string' || !owner) return [];
  const rows = ctx.configEditor.configuration().filter(({ entry, inserted, override, inherited }) =>
    inserted === true && entry.options.name === presetModule && id(entry.options.id) &&
    entry.fiber?.state === ACTIVE && !entry.disabled && !Object.keys(override).length &&
    personal(inherited?.id) && isDeepStrictEqual(entry.options.config, inherited));
  const ids = new Map(), presets = new Map();
  for (const { entry, inherited } of rows) {
    ids.set(entry.options.id, (ids.get(entry.options.id) ?? 0) + 1);
    presets.set(inherited.id, (presets.get(inherited.id) ?? 0) + 1);
  }
  return rows.flatMap(({ entry, inherited }) => {
    const rowId = entry.options.id, presetId = inherited.id;
    if (ids.get(rowId) !== 1 || presets.get(presetId) !== 1) return [];
    if (roster) {
      const matches = roster.filter(item => item.id === presetId);
      if (matches.length !== 1 || matches[0].broken !== undefined) return [];
    }
    let fingerprint;
    try { fingerprint = digest([owner, rowId, inherited]); }
    catch { return []; } // An unsupported row must not hide unrelated definitions.
    const old = previous?.get(rowId);
    const version = old?.entry.deref() === entry && old.fiber.deref() === entry.fiber &&
      old.fingerprint === fingerprint ? old.version : digest([randomUUID(), fingerprint]);
    current.set(rowId, { entry: new WeakRef(entry), fiber: new WeakRef(entry.fiber), fingerprint, version });
    return [{ source: inherited, origin: { rowId, presetId, version } }];
  });
}

async function read(ctx, expected) {
  const row = localRows(ctx).find(r => isDeepStrictEqual(r.origin, expected));
  check(row, conflict);
  const source = structuredClone(row.source);
  const base = describe(source);
  schemas(source);
  try {
    const doc = await ctx.agentPresets.readDocument(source.id);
    const resolved = await ctx.agentPresets.resolve(source.id);
    const after = localRows(ctx).find(r => isDeepStrictEqual(r.origin, row.origin));
    check(after && isDeepStrictEqual(after.source, source) && resolved.id === source.id &&
      resolved.broken === undefined && doc.agentPreset === source.id && doc.name === source.name &&
      doc.description === source.description && doc.content === stringifyEntryYaml(source.plugins, { lineWidth: -1 }), conflict);
  } catch {
    // Never revive an observed broken/removed registration, or invalidate
    // a newer generation if an older read finishes late.
    const current = generations.get(ctx);
    if (current.get(expected.rowId)?.version === expected.version) current.delete(expected.rowId);
    check(false, conflict);
  }
  return { source, base, origin: row.origin };
}

export async function inspect(ctx, request) {
  if (request.op === 'list') {
    fields(request, ['op']);
    const roster = await ctx.agentPresets.list();
    check(Array.isArray(roster), conflict);
    const rows = localRows(ctx, roster).map(r => r.origin);
    return { rows };
  }
  if (request.op === 'load') {
    fields(request, ['op', 'origin']);
    const { base, origin } = await read(ctx, request.origin);
    return { base, origin };
  }
  check(request.op === 'test' || request.op === 'export');
  fields(request, ['op', 'origin', 'draft', 'probe', 'receipt']);
  const { source, origin } = await read(ctx, request.origin);
  const { next, changes, test } = candidate(source, request.draft, request.probe);
  schemas(next);
  const receipt = digest([origin, next, request.probe]);
  if (request.op === 'test') return { changes, test, receipt };
  check(request.receipt === receipt && changes.length > 0, '差分を再検証してから書き出してください。');
  // An inert review document, not a patch, preset bundle or registration.
  return { report: { format: 'tobkiri-preset-review/1', origin, applied: false, modelCalls: 0,
    toolCalls: 0, changes, probe: request.probe, test, receipt } };
}

function local(request) {
  const h = request.headers;
  const host = h.get('host');
  return request.method === 'POST' && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.test(host)
    && ['http://' + host, 'https://' + host].includes(h.get('origin'))
    && h.get('sec-fetch-site') === 'same-origin' && h.get('content-type') === 'application/json'
    && h.get('x-tobkiri-preset-check') === '1' && !new URL(request.url).search;
}

export function apply(ctx) {
  // DSH Connection checks owner authentication for exact Fetch routes.
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/tobkiri-preset-check', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      const reply = (data, status = 200) => Response.json(data, { status,
        headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
      if (!local(request)) return reply({ error: 'ローカルの本人確認が必要です。' }, 403);
      try {
        const raw = await request.text();
        check(Buffer.byteLength(raw) <= 49152, '入力が大きすぎます。');
        return reply(await inspect(ctx, JSON.parse(raw)));
      } catch (error) {
        return reply({ error: error instanceof Refusal ? error.message : '登録状態または定義を検証できません。' }, 409);
      }
    },
  }));
}
