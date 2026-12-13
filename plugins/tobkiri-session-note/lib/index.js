// The desktop launches dsh web on a free port. A browser origin is not a
// durable home for a conversation's note; use the active DSH home instead.
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const LIMIT = 65536; // UTF-16 code units, not bytes on the wire
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function accessNote({ sessionId, op, revision, text }) {
  const home = process.env.DSH_HOME?.trim() ? process.env.DSH_HOME : join(homedir(), '.dsh');
  const dir = join(home, '.dsh-desktop', 'session-notes');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, 'notes.sqlite'));
  try {
    db.exec('CREATE TABLE IF NOT EXISTS notes (session TEXT PRIMARY KEY, revision INTEGER NOT NULL, text TEXT NOT NULL) STRICT');
    if (op === 'save') {
      // Compare and commit in one SQL statement, also for two first saves.
      const saved = revision === 0
        ? db.prepare('INSERT INTO notes VALUES (?, 1, ?) ON CONFLICT(session) DO NOTHING RETURNING revision, text')
          .get(sessionId, text)
        : db.prepare('UPDATE notes SET revision = revision + 1, text = ? WHERE session = ? AND revision = ? RETURNING revision, text')
          .get(text, sessionId, revision);
      if (saved) return [200, saved];
    }
    const latest = db.prepare('SELECT revision, text FROM notes WHERE session = ?').get(sessionId);
    return [op === 'read' ? 200 : 409, latest ?? { revision: 0, text: '' }];
  } finally {
    db.close();
  }
}

async function handle(scope, req, res, peer) {
  const reply = (code, payload = {}) => {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(payload));
  };
  // Keep DSH's own route admission. Do not accept a claimed user identity,
  // session path, or database location from the caller.
  if (peer?.principal?.kind !== 'owner' || peer.signal.aborted ||
      !LOOPBACK.has(req.socket.remoteAddress) || req.headers.origin !== scope.webServer.getOrigin()) return reply(403);
  if (req.method !== 'POST') return reply(405);
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(415);
  let input;
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > LIMIT * 6 + 2048) {
        req.resume();
        return reply(413);
      }
      chunks.push(chunk);
    }
    input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return reply(400);
  }
  const { sessionId, op, revision, text } = input ?? {};
  if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]{0,255}$/.test(sessionId)) return reply(400);
  if (op !== 'read' && op !== 'save') return reply(400);
  if (op === 'save' && (!Number.isSafeInteger(revision) || revision < 0 || typeof text !== 'string' ||
      text.length > LIMIT || text.includes('\0'))) return reply(400);

  try {
    // A reopened conversation can be persisted but not yet attached to an Agent.
    const session = scope.sessions.get(sessionId) ?? await scope.get('sessionPersistence')?.stat(sessionId);
    if (!session) return reply(404);
    if (peer.signal.aborted) return reply(403);
    return reply(...accessNote(input));
  } catch {
    // Never send raw SQLite errors, note contents or local paths as diagnostics.
    return reply(503);
  }
}

// Missing optional services must not block web boot in another composition.
export const inject = [];
export function apply(ctx) {
  ctx.inject(['webServer', 'sessions'], scope => {
    scope.effect(() => scope.webServer.register({
      kind: 'exact', path: '/tobkiri/session-note', auth: 'required',
      handler: (req, res, peer) => handle(scope, req, res, peer),
    }), 'tobkiri-session-note.route');
  });
}
