import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';

export const maxBytes = 32 * 1024;
export const sha = input => createHash('sha256').update(input).digest('hex');
export class Refusal extends Error {}
export function check(ok, why = 'ローカルの対象と権限を確認できません。') {
  if (!ok) throw new Refusal(why);
}
export const message = e => e instanceof Refusal ? e.message : '処理を確認できません。対象の状態を調べてください。';

export function pathParts(name) {
  check(typeof name === 'string' && name.length <= 180);
  const parts = name.split('/');
  check(parts.length <= 8 && parts.every(p => /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(p) && !/[ .]$/.test(p))
    && /\.(txt|md|css|html|js|jsx|ts|tsx|py|go|rs|c|h|cpp|java|kt|vue)$/i.test(name)
    && !/(?:secret|credential|passwd|password|token|cookie|\.env|api[-_ ]?key|private|id_rsa|ssh|認証|秘密|パスワード)/i.test(name),
  '対象外の名前です。隠し項目、秘密情報、絶対パスは使えません。');
  return parts;
}

export function plain(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  check(bytes.length <= maxBytes && !/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u202A-\u202E\u2066-\u2069]/u.test(text)
    && !/(?:-----BEGIN [^\n]*PRIVATE KEY|(?:passw(?:or)?d|token|api[_ -]?key|secret|cookie|authorization|access_key_id|パスワード)\s*["']?\s*[:=]|bearer\s+\S+|(?:sk-|gh[pousr]_|github_pat_|AKIA)[A-Za-z0-9_-]{12,}|:\/\/[^/\s]+:[^/\s]+@)/i.test(text),
  '機密らしい内容、制御文字、または大きなファイルは保存しません。');
  return text;
}

export async function maybe(path) {
  try { return await lstat(path, { bigint: true }); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
}

const identity = st => String(st.dev) + ':' + String(st.ino);
export function policy(ctx, agent) {
  const s = agent.session;
  const p = ctx.sandboxPolicy.resolve({ session: s });
  check(!ctx.workspaceRegistry.archivedSessionIds.includes(s.id) && ctx.sessions.get(s.id) === s
    && s.header.origin !== 'subagent' && !s.header.delegationDepth && s.header.cwd
    && ctx.workingDirectory.host(s) === undefined && ctx.workingDirectory.get(s) === p.workspaceRoot
    && p.mode === 'workspace-write' && p.sessionId === s.id && typeof process.getuid === 'function',
  '通常のローカル会話と workspace-write が必要です。');
  return p;
}

export async function scopeOf(ctx, agent) {
  const root = policy(ctx, agent).workspaceRoot;
  const profile = ctx.profileContext.dir;
  check(root !== sep && root !== homedir() && resolve(root) === root && await realpath(root) === root
    && !root.startsWith(profile + sep) && root !== profile && !profile.startsWith(root + sep), '対象の作業ディレクトリを確認してください。');
  const stat = await maybe(root);
  check(stat?.isDirectory() && stat.uid === BigInt(process.getuid()), '作業ディレクトリの所有者を確認してください。');
  const s = agent.session;
  const key = sha(JSON.stringify([s.id, s.header.createdAt, root, identity(stat)]));
  return { root, key, agent };
}

// Native metadata supplements ctx.fs, which intentionally has no link count or
// directory inode. All workspace byte I/O and mutations stay on the DSH provider.
async function locate(ctx, scope, name, signal) {
  const { root, agent, key } = scope;
  const parts = pathParts(name);
  const path = join(root, ...parts);
  check((await scopeOf(ctx, agent)).key === key);
  let dir = root;
  const directories = [];
  for (const part of parts.slice(0, -1)) {
    dir = join(dir, part);
    const stat = await maybe(dir);
    check(stat?.isDirectory() && stat.uid === BigInt(process.getuid()), '親ディレクトリが対象外です。');
    directories.push(identity(stat));
  }
  const stat = await maybe(path);
  check(!stat || (stat.isFile() && stat.nlink === 1n && stat.uid === BigInt(process.getuid())
    && stat.size <= BigInt(maxBytes) && (stat.mode & 0o7111n) === 0n),
  '通常の所有ファイルだけが対象です。リンク、特殊ファイル、実行属性、32 KiB 超は使えません。');
  const fs = ctx.fs;
  const target = await fs.resolve(name, { cwd: root, signal });
  check(fs.processPathFromHostPath(path) === path && fs.processPath(target) === path
    && target.displayPath === path && fs.contains(await fs.resolve(root, { signal }), target));
  const info = await fs.stat(target, signal);
  check(stat ? info?.type === 'file' && info.size === Number(stat.size) : !info);
  return { target, path, parents: sha(JSON.stringify(directories)), version: info?.version ?? null };
}

export async function snapshot(ctx, scope, name, signal, expected) {
  const first = await locate(ctx, scope, name, signal);
  if (expected) check(first.parents === expected.parents && first.version === expected.version, '競合：現在の版または親が変わりました。');
  const bytes = first.version === null ? null : await ctx.fs.readBytes(first.target, signal, maxBytes);
  const last = await locate(ctx, scope, name, signal);
  check(first.parents === last.parents && first.version === last.version, '競合：読取中に変更されました。');
  if (bytes) plain(bytes);
  const hash = bytes === null ? null : sha(bytes);
  if (expected && 'hash' in expected) check(hash === expected.hash, '競合：内容が一致しません。');
  return { ...last, hash, bytes };
}

export function stamp({ version, parents, hash }) { return { version, parents, hash }; }

// Respect a stricter existing read-before-write policy. On the default bare
// policy, require the exact observed file (or absence), never an unconditional write.
export function guarded(kind, version, existing) {
  if (kind !== 'write') check(version !== null, '対象ファイルがありません。');
  const required = kind === 'write'
    ? version === null ? { kind: 'createIfAbsent' } : { kind: 'replaceIfVersion', version }
    : { version };
  if (existing === undefined) return required;
  check(existing.kind === required.kind && existing.version === required.version, '競合：既存の編集条件に合いません。');
  return existing;
}
