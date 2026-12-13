// The only subprocess is Git. No shell, revision expressions from the user,
// worktree writes, external diff drivers, lazy object retrieval or user hooks.
import { spawnSync } from 'node:child_process';
import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { devNull } from 'node:os';
import { join } from 'node:path';

const MAX_FILE = 256 * 1024;
const MAX_PATCHES = 2 * 1024 * 1024;
const MAX_CHANGES = 100;
export class ChangeLimitError extends Error {
  constructor() {
    super('More than ' + MAX_CHANGES + ' changes: narrow the scope with --path.');
    this.limit = MAX_CHANGES;
  }
}
const sensitive = /(^|\/)(\.env([.-].*)?|\.npmrc|\.netrc|\.pypirc|\.ssh|\.aws|\.gnupg|\.kube|id_(rsa|ed25519|ecdsa)|\.?(credentials?|secrets?)([.-].*)?|[^/]+\.(key|pem|pfx|p12))($|\/)/i;

export function seal(data) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

export function localPath(path) {
  if (typeof path !== 'string' || /[\\:\x00-\x1f\x7f]/.test(path) ||
      path.split('/').some(part => !part || part === '.' || part === '..' || /^\.git$/i.test(part))) {
    throw new Error('Use a literal, slash-separated path relative to the checkout root.');
  }
  return path;
}

function git(root, args, allowed = [0], maxBuffer = 4 * 1024 * 1024) {
  const result = spawnSync('git', [
    '--no-pager', '--no-optional-locks', '--literal-pathspecs', '--no-replace-objects',
    '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=' + devNull,
    '-c', 'diff.autoRefreshIndex=false', '-c', 'core.quotePath=false', ...args,
  ], {
    cwd: root, maxBuffer, timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LC_ALL: 'C',
      GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1',
      GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0',
    },
  });
  if (result.error?.code === 'ENOBUFS') throw new Error('too-large');
  if (result.error || !allowed.includes(result.status)) throw new Error('Local Git data unavailable.');
  return result.stdout;
}

export function checkout(path) {
  const root = realpathSync(path);
  const top = git(root, ['rev-parse', '--show-toplevel']).toString().replace(/\n$/, '');
  if (realpathSync(top) !== root) throw new Error('Select the Git checkout root.');
  return root;
}

export function gitDirectories(root) {
  // Worktrees and --separate-git-dir can put the index outside the checkout.
  const paths = git(root, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir']);
  return paths.toString().replace(/\n$/, '').split('\n').map(p => realpathSync(p));
}

function fileStat(root, path) {
  // Check *every* component, including a directory replaced by a symlink.
  let full = root, info;
  for (const part of path.split('/')) {
    full = join(full, part);
    info = lstatSync(full);
    if (info.isSymbolicLink()) throw new Error('symlink');
  }
  if (!info.isFile() || realpathSync(full) !== full) throw new Error('not-regular');
  return info;
}

function checkedText(bytes) {
  if (bytes.length > MAX_FILE) throw new Error('too-large');
  if (bytes.includes(0) || !isUtf8(bytes)) throw new Error('binary');
  return createHash('sha256').update(bytes).digest('hex');
}

const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames',
  '--ignore-submodules=all', '--no-relative'];

function tracked(root, layer, paths) {
  const options = layer === 'staged' ? ['--cached'] : [];
  const raw = git(root, [...diff, ...options, '--raw', '--no-abbrev', '-z', '--', ...paths]);
  if (!isUtf8(raw)) throw new Error('Non-UTF-8 filenames cannot be pinned.');
  const fields = raw.toString().split('\0');
  const changes = [];
  // --no-renames gives exactly one pathname for each raw record.
  for (let i = 0; i < fields.length - 1; i += 2) {
    const [from, to, before, after, status] = fields[i].slice(1).split(' ');
    changes.push({ layer, path: localPath(fields[i + 1]), status, from, to, before, after });
  }
  return changes;
}

function patch(root, entry) {
  const { path, layer, status } = entry;
  if (status === 'U') throw new Error('unmerged');
  if (entry.from === '120000' || entry.to === '120000') throw new Error('symlink');
  const added = layer === 'untracked';
  if (added || (layer === 'unstaged' && status !== 'D')) {
    const info = fileStat(root, path);
    if (added) {
      const other = git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', path]);
      if (other.toString() !== path + '\0') throw new Error('ignored-or-not-untracked');
    }
    if (info.size > MAX_FILE) throw new Error('too-large');
    entry.working = checkedText(readFileSync(join(root, path)));
  }
  for (const oid of [entry.before, entry.after]) {
    if (oid && !/^0+$/.test(oid)) checkedText(git(root, ['cat-file', 'blob', oid], [0], MAX_FILE));
  }
  // --no-index against the null device produces a normal new-file patch,
  // including the executable bit and missing-final-newline marker, without add.
  const bytes = added
    ? git(root, ['diff', '--no-index', '--full-index', '--no-color', '--no-ext-diff', '--no-textconv',
      '--', devNull, path], [1])
    : git(root, [...diff, ...(layer === 'staged' ? ['--cached'] : []), '--full-index', '--', path]);
  if (!bytes.length || !isUtf8(bytes) || bytes.includes(0)) throw new Error('unavailable');
  return bytes.toString();
}

function scopeOf(options) {
  const scope = {};
  for (const key of ['path', 'untracked', 'exclude']) {
    scope[key] = [...new Set((options[key] ?? []).map(localPath))].sort();
  }
  if (Object.values(scope).flat().length > MAX_CHANGES) throw new Error('Narrow the selected paths.');
  return scope;
}

export function snapshot(root, options) {
  const scope = scopeOf(options);
  // Git can run a clean/process filter even during a read-only worktree diff.
  // Decline such checkouts, rather than running the filter or changing it.
  if (git(root, ['config', '--includes', '--name-only', '--get-regexp',
    '^filter\\..*\\.(clean|process)$'], [0, 1]).length) {
    throw new Error('Custom Git filters are unsupported; no review was captured.');
  }
  const head = git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], [0, 1]).toString().trim() || null;
  const files = [
    ...tracked(root, 'staged', scope.path),
    ...tracked(root, 'unstaged', scope.path),
    ...scope.untracked.map(path => ({ layer: 'untracked', path, status: '?' })),
  ];
  if (files.length > MAX_CHANGES) throw new ChangeLimitError();
  let remaining = MAX_PATCHES;
  for (const entry of files) {
    const { path } = entry;
    if (scope.exclude.some(p => p === path || path.startsWith(p + '/'))) entry.omitted = 'excluded';
    else if (sensitive.test(path)) entry.omitted = 'sensitive-name';
    // Git treats even a literal path as a subtree when a file becomes a
    // directory. Never fold descendants (including excluded ones) into it.
    else if (files.some(f => f.layer === entry.layer && f.path.startsWith(path + '/'))) {
      entry.omitted = 'file-directory-transition';
    }
    else if (remaining <= 0) entry.omitted = 'patch-limit';
    else {
      try {
        const text = patch(root, entry);
        remaining -= Buffer.byteLength(text);
        if (remaining < 0) entry.omitted = 'patch-limit';
        else entry.diff = text;
      } catch (error) {
        const reasons = ['unmerged', 'symlink', 'not-regular', 'ignored-or-not-untracked', 'too-large', 'binary'];
        entry.omitted = reasons.includes(error.message) ? error.message : 'unavailable';
      }
    }
  }
  return { version: 1, root, head, scope, files };
}

// Reject observed drift between reads. This is not an atomic filesystem lock.
export function capture(root, scope) {
  const data = snapshot(root, scope);
  const id = seal(data);
  if (id !== seal(snapshot(root, scope))) throw new Error('Changes detected while reading. Retry.');
  return { id, data };
}
