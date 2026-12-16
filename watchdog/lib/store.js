/**
 * The lessons: what the user corrected, kept on disk between sessions and
 * restarts.
 *
 * One JSON file, read fresh on every use, so an edit made by hand — deleting a
 * lesson, rewording one, setting `"disabled": true` — takes effect on the next
 * turn without restarting dsh. Written to a sibling and renamed over, so a
 * crash mid-write leaves the previous file rather than half of one.
 *
 * Where it lives: `$DSH_HOME/tobkiri-watchdog/lessons.json` (dsh's own
 * `~/.dsh` when `DSH_HOME` is unset), beside the profile the plugin runs in.
 */

import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** Default location of the lessons file. */
export function defaultPath(env = process.env) {
  const home = env.DSH_HOME || join(homedir(), '.dsh');
  return join(home, 'tobkiri-watchdog', 'lessons.json');
}

/**
 * A lesson as stored.
 *
 * @typedef {object} Lesson
 * @property {string} id
 * @property {string} rule - the rule, as the learner model phrased it.
 * @property {string} check - what a reviewer looks for to tell it was broken.
 * @property {string} prompt - the user's own correction, word for word. This is
 *   what gets sent again.
 * @property {'workspace' | 'global'} scope
 * @property {string} [cwd] - the workspace a `workspace` lesson belongs to.
 * @property {string} [sessionId] - where it was learned.
 * @property {number} createdAt
 * @property {number} seen - how many times the user has made this correction.
 * @property {number} hits - how many times the watchdog has re-sent it.
 * @property {number} [lastHitAt]
 * @property {boolean} [disabled]
 */

/** Normalize a path for comparison: separators and case on Windows. */
function samePath(left, right) {
  if (!left || !right) return false;
  const norm = (path) => {
    const value = String(path).replace(/[\\/]+$/, '').replace(/\\/g, '/');
    return process.platform === 'win32' ? value.toLowerCase() : value;
  };
  return norm(left) === norm(right);
}

/**
 * @param {string} path - the lessons file.
 * @param {{ now?: () => number }} [options]
 */
export function createStore(path, options = {}) {
  const now = options.now ?? Date.now;

  /** @returns {Lesson[]} */
  function load() {
    let raw;
    try {
      raw = readFileSync(path, 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') return [];
      throw error;
    }
    const data = JSON.parse(raw);
    const lessons = Array.isArray(data) ? data : Array.isArray(data?.lessons) ? data.lessons : [];
    return lessons.filter((lesson) => lesson && typeof lesson.id === 'string'
      && typeof lesson.rule === 'string' && typeof lesson.prompt === 'string');
  }

  /** @param {Lesson[]} lessons */
  function save(lessons) {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, lessons }, null, 2) + '\n', 'utf8');
    renameSync(tmp, path);
  }

  return {
    path,
    load,

    /**
     * The lessons that apply to a workspace: every global one and that
     * workspace's own, skipping disabled ones.
     */
    relevant(cwd) {
      return load().filter((lesson) => !lesson.disabled
        && (lesson.scope === 'global' || samePath(lesson.cwd, cwd)));
    },

    /**
     * Record a new lesson, unless the same words are already on file for the
     * same place, in which case that one is counted again.
     *
     * @returns {Lesson} the lesson stored or counted.
     */
    add({ rule, check, prompt, scope, cwd, sessionId }) {
      const lessons = load();
      const text = prompt.trim();
      const existing = lessons.find((lesson) => lesson.prompt.trim() === text
        && (lesson.scope === 'global' || samePath(lesson.cwd, cwd)));
      if (existing) {
        existing.seen = (existing.seen ?? 1) + 1;
        save(lessons);
        return existing;
      }
      const lesson = {
        id: randomUUID().slice(0, 8),
        rule,
        check,
        prompt: text,
        scope: scope === 'global' ? 'global' : 'workspace',
        ...(scope === 'global' || !cwd ? {} : { cwd }),
        ...(sessionId ? { sessionId } : {}),
        createdAt: now(),
        seen: 1,
        hits: 0,
      };
      // A workspace lesson with no workspace to belong to would match nothing.
      if (lesson.scope === 'workspace' && !lesson.cwd) lesson.scope = 'global';
      lessons.push(lesson);
      save(lessons);
      return lesson;
    },

    /** The user made a correction that is already on file: count it. */
    seenAgain(id) {
      const lessons = load();
      const lesson = lessons.find((item) => item.id === id);
      if (!lesson) return;
      lesson.seen = (lesson.seen ?? 1) + 1;
      save(lessons);
    },

    /** The watchdog re-sent these lessons. */
    hit(ids) {
      const lessons = load();
      let changed = false;
      for (const lesson of lessons) {
        if (!ids.includes(lesson.id)) continue;
        lesson.hits = (lesson.hits ?? 0) + 1;
        lesson.lastHitAt = now();
        changed = true;
      }
      if (changed) save(lessons);
    },
  };
}
