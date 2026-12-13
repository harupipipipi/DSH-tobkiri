#!/usr/bin/env node
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { capture, ChangeLimitError, checkout, gitDirectories, localPath, seal } from './snapshot.mjs';

const help = [
  'dsh-local-review pin  REPO STORE [--path PATH] [--exclude PATH] [--untracked FILE] …',
  'dsh-local-review list REPO STORE',
  'dsh-local-review show REPO STORE ID [--file FILE] [--html]',
  'dsh-local-review note REPO STORE ID --revision N [--file FILE] --finding TEXT',
  'dsh-local-review note REPO STORE ID --revision N [--file FILE] --check TEXT --result pass|fail|skipped',
].join('\n');

function ensure(ok, message = help) {
  if (!ok) throw new Error(message);
}

// Never follow a store alias into the checkout. New stores require an existing
// parent. Both the snapshots and their separate notes are create-only.
function storage(root, path, create) {
  const absolute = resolve(path);
  const store = join(realpathSync(dirname(absolute)), basename(absolute));
  for (const protectedPath of [root, ...gitDirectories(root)]) {
    const rel = relative(protectedPath, store);
    ensure(isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep),
      'Choose a store outside the checkout and Git metadata.');
  }
  ensure(!store.split(sep).some(p => p.toLowerCase() === '.git'), 'Choose a store outside Git metadata.');
  if (create) {
    try { mkdirSync(store, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const info = lstatSync(store);
  ensure(info.isDirectory() && realpathSync(store) === store, 'Use a real directory, not a link.');
  if (process.platform !== 'win32') {
    ensure(info.uid === process.getuid() && !(info.mode & 0o077), 'Use a private store (0700).');
  }
  return store;
}

function save(path, object) {
  writeFileSync(path, JSON.stringify(object) + '\n', { flag: 'wx', mode: 0o600 });
}

function load(path) {
  const info = lstatSync(path);
  ensure(info.isFile() && info.size < 16 * 1024 * 1024, 'Invalid local record.');
  return JSON.parse(readFileSync(path, 'utf8'));
}

function readPin(store, id) {
  ensure(/^[0-9a-f]{64}$/.test(id), 'Use the full pinned ID.');
  const pin = load(join(store, id + '.json'));
  ensure(pin.data?.version === 1 && seal(pin.data) === id, 'Snapshot integrity check failed.');
  return pin;
}

function readNotes(store, id) {
  const notes = [];
  const names = readdirSync(store).filter(name => name.startsWith(id + '.') && name.endsWith('.note'));
  for (let i = 1; i <= names.length; i++) {
    const note = load(join(store, id + '.' + i + '.note'));
    ensure(note.id === id && note.revision === i, 'Wrong snapshot or note revision.');
    notes.push(note);
  }
  return notes;
}

function record(store, id, opts, revision) {
  ensure(opts.revision === String(revision), 'Revision conflict. Show this review again.');
  const finding = opts.finding !== undefined;
  ensure(finding !== (opts.check !== undefined));
  ensure(finding ? opts.result === undefined : ['pass', 'fail', 'skipped'].includes(opts.result));
  const text = finding ? opts.finding : opts.check;
  ensure(text.trim() && text.length <= 8192, 'Enter 1–8192 characters.');
  const note = { id, revision: revision + 1, at: new Date().toISOString(), file: opts.file,
    kind: finding ? 'finding' : 'check', result: opts.result, text };
  save(join(store, id + '.' + note.revision + '.note'), note);
  console.log(id + ' revision ' + note.revision);
}

// Repository text and notes are data, not terminal instructions or HTML.
function safe(text) {
  return text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

// Count diff layers, not paths. Never substitute current text or list newly
// changed paths in a report for an earlier snapshot.
function coverage(files) {
  const reasons = new Map();
  let count = 0;
  for (const f of files) {
    if (f.omitted) reasons.set(f.omitted, (reasons.get(f.omitted) ?? 0) + 1);
    else count++;
  }
  const omitted = [...reasons].map(([reason, n]) => reason + ': ' + n).join(', ');
  return { count, text: count + '/' + files.length + ' 件' + (omitted ? '（未取得 ' + omitted + '）' : '') };
}

function compare(root, scope) {
  try {
    const { id, data } = capture(root, scope);
    return { id, text: coverage(data.files).text };
  } catch (error) {
    return { id: null, text: error instanceof ChangeLimitError
      ? '未取得（変更が上限 ' + error.limit + ' 件を超過）' : '未取得' };
  }
}

function show(pin, id, current, notes, opts) {
  const { data } = pin;
  const pinned = coverage(data.files);
  const stale = !current.id ? 'UNKNOWN / 現在の差分は未取得'
    : current.id !== id ? 'STALE / 現在の取得結果が異なります。固定版の所見です。再度 pin してください。'
    : !pinned.count ? 'PARTIAL / 取得した差分は0件。内容は未照合です。'
    : pinned.count < data.files.length ? 'PARTIAL / 取得した範囲のみ一致。除外・未取得あり'
    : 'MATCH / 選択範囲が一致（未選択は対象外）';
  function noteText(n) {
    const target = n.file ? data.files.filter(f => f.path === n.file) : data.files;
    const count = target.filter(f => !f.omitted).length;
    const scope = !count ? '（差分未取得・内容未照合）' : count < target.length ? '（一部未取得）' : '';
    return '#' + n.revision + ' ' + n.at + ' [' + (n.file ?? '全体') + ']' + scope + ' ' +
      (n.kind === 'finding' ? '所見' : '検証・自己申告: ' + n.result) + '\n' + n.text;
  }
  const visible = notes.filter(n => !opts.file || !n.file || n.file === opts.file);
  const shown = opts.file ? data.files.filter(f => f.path === opts.file) : data.files;
  const sections = [
    ['固定した差分', [stale, 'ID: ' + id, 'Current: ' + (current.id ?? 'unknown'),
      '固定版の取得: ' + pinned.text, '現在の取得: ' + current.text,
      ...(opts.file ? ['表示中の固定差分: ' + opts.file + ' / ' + coverage(shown).text] : []),
      'HEAD: ' + (data.head ?? 'unborn'), data.root, '保存: ' + pin.at,
      '照合: ' + new Date().toISOString() + '（再確認は show を実行）',
      '対象: ' + JSON.stringify(data.scope), 'revision: ' + notes.length].join('\n')],
    ['所見・検証記録', '記録の対象: 固定版 ' + id + '\n' + (visible.map(noteText).join('\n\n') || '記録なし')],
  ];
  for (const f of shown) {
    sections.push([f.layer + ' ' + f.status + ' · ' + f.path, f.omitted ? '未取得: ' + f.omitted : f.diff]);
  }
  if (!opts.html) {
    console.log(sections.map(([title, body]) => safe('## ' + title + '\n' + body)).join('\n\n'));
    return;
  }
  const escape = s => safe(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  console.log('<!doctype html><html lang="ja"><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>固定版レビュー</title><style>body{max-width:72rem;margin:auto;padding:1rem;font:1rem/1.6 system-ui;' +
    'overflow-wrap:anywhere}pre{white-space:pre-wrap;background:#eef3f6;color:#182838;padding:1rem}' +
    'nav a{display:block;padding:.5rem}a:focus{outline:3px solid}</style>' +
    '<main id="top"><h1>固定版レビュー</h1><nav aria-label="目次">' +
    sections.map(([t], i) => '<a href="#s' + i + '">' + escape(t) + '</a>').join('') + '</nav>' +
    sections.map(([t, b], i) => '<section aria-labelledby="s' + i + '"><h2 id="s' + i + '">' +
      escape(t) + '</h2><pre>' + escape(b) + '</pre><a href="#top">目次に戻る</a></section>').join('') +
    '</main></html>');
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === '--help') return console.log(help);
  const str = { type: 'string' };
  const multi = { type: 'string', multiple: true };
  const options = {
    pin: { path: multi, untracked: multi, exclude: multi }, list: {},
    show: { file: str, html: { type: 'boolean' } },
    note: { revision: str, file: str, finding: str, check: str, result: str },
  };
  ensure(Object.hasOwn(options, command));
  const { positionals, values } = parseArgs({ args, options: options[command], allowPositionals: true });
  ensure(positionals.length === (command === 'pin' || command === 'list' ? 2 : 3));
  const [repo, dir, id] = positionals;
  const root = checkout(repo);
  const store = storage(root, dir, command === 'pin');
  if (command === 'pin') {
    const pinned = capture(root, values);
    ensure(pinned.data.files.length, 'No changes in the selected scope.');
    const path = join(store, pinned.id + '.json');
    try { save(path, { at: new Date().toISOString(), data: pinned.data }); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      readPin(store, pinned.id); // an identical pin must not reset its notes
    }
    console.log(pinned.id);
    return;
  }
  if (command === 'list') {
    for (const name of readdirSync(store).sort()) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      const key = name.slice(0, 64);
      const pin = readPin(store, key);
      if (pin.data.root === root) console.log(safe(key + ' ' + pin.at + ' 未照合: show で確認'));
    }
    return;
  }
  const pin = readPin(store, id);
  ensure(pin.data.root === root, 'This review belongs to another checkout.');
  if (values.file !== undefined) {
    localPath(values.file);
    ensure(pin.data.files.some(f => f.path === values.file), 'File not in the selected snapshot.');
  }
  const notes = readNotes(store, id);
  const current = compare(root, pin.data.scope);
  if (command === 'show') return show(pin, id, current, notes, values);
  ensure(id === current.id, 'Stale or unavailable. Show the pinned review and pin a new version.');
  record(store, id, values, notes.length);
}

try { main(); }
catch (error) {
  // Avoid echoing raw file contents, paths or Git diagnostics.
  console.error(error.code === 'EEXIST' ? 'Revision conflict. Show this review again.'
    : error.code || error instanceof SyntaxError ? 'Cannot read the selected paths or options. Use --help.'
    : safe(error.message));
  process.exitCode = 1;
}
