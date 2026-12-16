// The lessons file. `node test/store.test.mjs`.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createStore, defaultPath } from '../lib/store.js';

const dir = mkdtempSync(join(tmpdir(), 'watchdog-store-'));
try {
  // --- where it lives ---
  {
    assert.equal(defaultPath({ DSH_HOME: '/x/home' }), join('/x/home', 'tobkiri-watchdog', 'lessons.json'));
    assert.ok(defaultPath({}).endsWith(join('.dsh', 'tobkiri-watchdog', 'lessons.json')));
    console.log('ok  beside the dsh profile');
  }

  const path = join(dir, 'nested', 'lessons.json');
  const store = createStore(path, { now: () => 1000 });

  // --- empty, then one lesson ---
  {
    assert.deepEqual(store.load(), [], 'no file is no lessons');
    const lesson = store.add({ rule: 'push しない', check: 'git push', prompt: ' 勝手に push しないで ', scope: 'workspace', cwd: '/work/a', sessionId: 's1' });
    assert.equal(lesson.prompt, '勝手に push しないで');
    assert.equal(lesson.cwd, '/work/a');
    assert.equal(lesson.seen, 1);
    assert.equal(lesson.hits, 0);
    assert.equal(lesson.createdAt, 1000);
    const disk = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(disk.version, 1);
    assert.equal(disk.lessons.length, 1);
    console.log('ok  a lesson is written to disk');
  }

  // --- scoping ---
  {
    store.add({ rule: 'pnpm を使う', check: 'npm install', prompt: 'npm じゃなくて pnpm', scope: 'global', cwd: '/work/a' });
    assert.equal(store.relevant('/work/a').length, 2);
    assert.equal(store.relevant('/work/a/').length, 2, 'a trailing slash is the same workspace');
    assert.equal(store.relevant('/work/b').length, 1, 'only the global one elsewhere');
    assert.equal(store.load().find((l) => l.scope === 'global').cwd, undefined, 'a global lesson has no workspace');
    console.log('ok  workspace lessons stay in their workspace');
  }

  // --- the same words twice are one lesson ---
  {
    const again = store.add({ rule: 'x', check: 'y', prompt: '勝手に push しないで', scope: 'workspace', cwd: '/work/a' });
    assert.equal(store.load().length, 2);
    assert.equal(again.seen, 2);
    store.seenAgain(again.id);
    assert.equal(store.load().find((l) => l.id === again.id).seen, 3);
    console.log('ok  a repeated correction is counted, not duplicated');
  }

  // --- hits, and a lesson switched off by hand ---
  {
    const [first] = store.load();
    store.hit([first.id]);
    assert.equal(store.load()[0].hits, 1);
    assert.equal(store.load()[0].lastHitAt, 1000);

    const raw = JSON.parse(readFileSync(path, 'utf8'));
    raw.lessons[0].disabled = true;
    writeFileSync(path, JSON.stringify(raw));
    assert.equal(store.relevant('/work/a').length, 1, 'a hand edit takes effect on the next read');
    console.log('ok  hits are counted and disabled lessons are skipped');
  }

  // --- a workspace lesson with no workspace ---
  {
    const lesson = store.add({ rule: 'r', check: 'c', prompt: 'no cwd here', scope: 'workspace' });
    assert.equal(lesson.scope, 'global');
    console.log('ok  a lesson with nowhere to belong is global');
  }

  // --- a plain array file, as someone might write by hand ---
  {
    const handPath = join(dir, 'hand.json');
    writeFileSync(handPath, JSON.stringify([{ id: 'h', rule: 'r', prompt: 'p', scope: 'global' }, { junk: true }]));
    assert.equal(createStore(handPath).relevant('/anything').length, 1);
    console.log('ok  a hand-written array works and junk is ignored');
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
