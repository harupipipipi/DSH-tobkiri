import { createHash } from 'node:crypto';

export const controls = ['read', 'readImage', 'write', 'edit', 'applyPatch'];
export const presetModule = '@deepseek-ai/dsh-agent-preset';
const persona = '@deepseek-ai/dsh-persona';
const skills = '@deepseek-ai/dsh-tool-skill';
const files = '@deepseek-ai/dsh-tool-fs';
const systemIds = new Set(['standard', 'chat', 'minimal', 'ptc', 'cordis']);
export const id = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(value);
export const personal = value => id(value) && !systemIds.has(value);
export const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
export class Refusal extends Error {}
export const conflict = '元版が変わったか対象外になりました。下書きは保持しています。';
export function check(condition, message = '未対応の定義または項目です。') {
  if (!condition) throw new Refusal(message);
}
export function fields(value, keys) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => keys.includes(k)));
}
function literal(text, limit, field, required = false) {
  check(typeof text === 'string' && text.length <= limit && (!required || !!text.trim()),
    field + '：' + (required ? '空欄不可、' : '') + limit + '文字以内で指定してください。');
  check(!/[\p{C}]/u.test(text.replaceAll('\n', '')) && !/\{\{|\}\}|!!js|__jsExpr/.test(text),
    field + '：制御文字やテンプレートは扱えません。');
  check(!/(?:-----BEGIN [^\n]*PRIVATE KEY|(?:passw(?:or)?d|token|api[_ -]?key|secret|cookie|authorization|access_key_id|パスワード)\s*["']?\s*[:=]|bearer\s+\S+|(?:sk-|gh[pousr]_|github_pat_|AKIA)[A-Za-z0-9_-]{12,}|:\/\/[^/\s]+:[^/\s]+@)/i.test(text),
    field + '：機密情報に見える文字列は扱えません。');
  return text;
}
function skillList(values) {
  check(Array.isArray(values) && values.length <= 64 && new Set(values).size === values.length &&
    values.every(s => typeof s === 'string' && s.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)),
  '除外 Skill：英小文字・数字・区切りのハイフンで重複なく指定してください（各64文字、合計64件まで）。');
  return [...values];
}

// Deliberately narrower than the Cordis schema. Only existing, literal,
// first-party child rows; no groups, conditions, extra fields or imports.
export function describe(definition) {
  fields(definition, ['id', 'name', 'description', 'order', 'plugins']);
  check(personal(definition.id) && (definition.order === undefined || Number.isFinite(definition.order)));
  check(Array.isArray(definition.plugins) && definition.plugins.length <= 3);
  const data = {
    name: literal(definition.name ?? '', 96, '表示名'),
    description: literal(definition.description ?? '', 800, '説明'),
    prefix: null, suffix: null, excluded: null, fileTools: null,
  };
  const ids = new Set(), modules = new Set();
  for (const row of definition.plugins) {
    fields(row, ['id', 'name', 'config']);
    check(id(row.id) && !ids.has(row.id) && !modules.has(row.name));
    ids.add(row.id); modules.add(row.name);
    const config = row.config === undefined ? {} : row.config;
    switch (row.name) {
      case persona:
        fields(config, ['prefix', 'suffix', 'complete', 'includeRuntimeContext']);
        check((config.complete === undefined || config.complete === false) &&
          (config.includeRuntimeContext === undefined || config.includeRuntimeContext === true));
        data.prefix = literal(config.prefix, 4000, '指示', true);
        data.suffix = literal(config.suffix ?? '', 2000, '補足');
        break;
      case skills:
        fields(config, ['excludedSkills']);
        data.excluded = skillList(config.excludedSkills ?? []);
        break;
      case files:
        fields(config, controls);
        check(Object.values(config).every(flag => typeof flag === 'boolean'));
        // DSH defaults apply_patch to edit, all other file switches to true.
        data.fileTools = controls.filter(k => config[k] ?? (k === 'applyPatch' ? config.edit : true) ?? true);
        break;
      default: check(false);
    }
  }
  return data;
}

export function candidate(source, draft, probe) {
  const base = describe(source);
  fields(draft, ['name', 'description', 'prefix', 'suffix', 'exclude', 'disable']);
  fields(probe, ['skill', 'fileTool']);
  const next = structuredClone(source);
  const name = literal(draft.name, 96, '表示名');
  if (name !== base.name) {
    if (name === '') delete next.name;
    else next.name = literal(name, 96, '表示名', true);
  }
  if (draft.description !== base.description) next.description = literal(draft.description, 800, '説明');
  const additions = skillList(draft.exclude);
  const disabled = draft.disable;
  check(Array.isArray(disabled) && disabled.length <= controls.length &&
    new Set(disabled).size === disabled.length && disabled.every(t => base.fileTools?.includes(t)),
  'ファイルツール：元の定義で有効な項目の除外だけが可能です。');
  if (base.prefix === null) check(draft.prefix === null && draft.suffix === null);
  if (base.excluded === null) check(!additions.length && !probe.skill, 'この定義には Skill 行がありません。');
  for (const row of next.plugins) {
    if (row.name === persona) {
      row.config.prefix = literal(draft.prefix, 4000, '指示', true);
      if (draft.suffix !== base.suffix) row.config.suffix = literal(draft.suffix, 2000, '補足');
    } else if (row.name === skills && additions.length) {
      row.config = { excludedSkills: skillList([...base.excluded, ...additions]) };
    } else if (row.name === files && disabled.length) {
      row.config ??= {};
      for (const key of disabled) row.config[key] = false;
    }
  }
  const result = describe(next);
  const changes = Object.keys(result).filter(key => JSON.stringify(base[key]) !== JSON.stringify(result[key]))
    .map(field => ({ field, before: base[field], after: result[field] }));
  check(typeof probe.skill === 'string' && typeof probe.fileTool === 'string');
  if (probe.skill) skillList([probe.skill]);
  if (probe.fileTool) check(base.fileTools && controls.includes(probe.fileTool));
  const test = {
    skillExcluded: probe.skill ? result.excluded.includes(probe.skill) : null,
    toolDeclared: probe.fileTool ? result.fileTools.includes(probe.fileTool) : null,
  };
  return { next, changes, test };
}
