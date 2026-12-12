import contract from './client.cjs';

const { seq, session, valid, maxEntries, maxRows } = contract;
const unknown = () => ({ kind: 'unknown' });
const check = condition => { if (!condition) throw Error('Cannot verify compaction'); };
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 256;
function replacement(event, start, end) {
  const op = event?.surfaceOp;
  return op?.op === 'replace' && op.startSeq === start && op.endSeq === end;
}

// Match only the official prune + replacement actually cited by this
// summary. Numeric range membership is not evidence: the surface is ordered
// by position, and a later replacement can precede a lower sequence.
function prune(at, ref) {
  const result = at(ref), marker = at(ref - 1);
  if (result?.type !== 'tool/result' || marker?.type !== 'compaction/prune') return null;
  const data = marker.data, source = data.shadowedRange.start;
  if (!seq(source) || source >= marker.seq || source !== data.shadowedRange.end
    || !Array.isArray(data.shadowedSeqs) || data.shadowedSeqs.length !== 1 || data.shadowedSeqs[0] !== source
    || !replacement(result, source, source) || !Array.isArray(result.sourceEventSeqs) || result.sourceEventSeqs.length !== 1
    || result.sourceEventSeqs[0] !== source || at(source)?.type !== 'tool/result') return null;
  return { source, marker: marker.seq, replacement: ref };
}

// Reads discriminators, occurrence references and bounded pairing IDs only.
// Never inspect a message, arguments, approval reason/outcome, result meta,
// raw summary, error string, command, terminal output or spill path.
export function project(events, first, last) {
  if (!seq(first) || !seq(last) || last < first || !Array.isArray(events)) return unknown();
  if (last - first >= maxEntries) return { kind: 'limit' };
  if (events.length !== last - first + 1 || events.some((e, i) => e?.seq !== first + i)) return unknown();
  const at = n => events[n - first];
  const closing = events.findLast(e => e.type === 'compaction/start' || e.type === 'compaction/end');
  if (!closing) return { kind: 'absent' };
  if (closing.type !== 'compaction/end') return { kind: 'incomplete' };
  if (Object.hasOwn(closing.data, 'error')) return { kind: 'failed' };
  const open = events.findLast(e => e.seq < closing.seq && e.type === 'compaction/start');
  if (!open || !id(open.data.compactionId) || closing.data.compactionId !== open.data.compactionId
    || closing.data.turn !== open.data.turn || (open.data.turn !== null && !seq(open.data.turn))) return unknown();
  if (events.some(e => e.seq < open.seq && ['compaction/start', 'compaction/summary', 'compaction/end'].includes(e.type)
    && e.data.compactionId === open.data.compactionId)) return unknown();
  const interior = events.slice(open.seq - first + 1, closing.seq - first);
  const summaries = interior.filter(e => e.type === 'compaction/summary');
  if (summaries.length !== 1 || interior.some(e => e.type === 'compaction/end' || e.type === 'session/end-seed')) return unknown();
  const [summary] = summaries, checkpoint = at(summary.seq + 1);
  const { shadowedSeqs: refs, shadowedRange: range, compactionId } = summary.data;
  if (!Array.isArray(refs) || !refs.length || refs.length > maxEntries || !range
    || compactionId !== open.data.compactionId || new Set(refs).size !== refs.length
    || !refs.every(n => seq(n) && n < open.seq) || refs[0] !== range.start || refs.at(-1) !== range.end
    || checkpoint?.type !== 'user/message' || !replacement(checkpoint, range.start, range.end)
    || !Array.isArray(checkpoint.sourceEventSeqs) || checkpoint.sourceEventSeqs.length !== refs.length + 2
    || checkpoint.sourceEventSeqs[0] !== open.seq || checkpoint.sourceEventSeqs[1] !== summary.seq
    || !refs.every((n, i) => checkpoint.sourceEventSeqs[i + 2] === n)) return unknown();

  let partial = first > 0;
  const tools = new Map(), asks = new Map(), rows = [], pruned = [];
  for (const e of events) {
    const n = e.seq;
    if (e.type === 'tool/call' && n < closing.seq) {
      tools.set(n, { kind: 'tool', at: n, later: null });
    } else if (e.type === 'tool/result' && e.surfaceOp === 'append') {
      if (!Array.isArray(e.sourceEventSeqs) || e.sourceEventSeqs.length !== 1) {
        partial = true;
        continue;
      }
      const ref = e.sourceEventSeqs[0], row = tools.get(ref);
      if (!row) continue;
      const call = at(ref).data;
      if (row.later !== null || !seq(call.turn) || !seq(call.step)
        || call.turn !== e.data.turn || call.step !== e.data.step) return unknown();
      // On native restore DSH itself can append a tool/result in order to
      // close an interrupted turn. Its code marks uncertainty, not completion.
      if (e.data.error?.code === 'TOOL_OUTCOME_UNKNOWN') row.kind = 'recovery';
      row.later = n;
    } else if (e.type === 'approval/asked') {
      const key = e.data.id;
      if (!id(key) || asks.has(key)) return unknown();
      asks.set(key, { kind: 'approval', at: n, later: null });
    } else if (e.type === 'approval/decided') {
      const row = asks.get(e.data.id);
      if (!row) continue;
      if (row.later !== null) return unknown();
      row.later = n;
    }
  }
  for (const row of [...tools.values(), ...asks.values()]) {
    // Keep requests outstanding when the bracket opened or first seen
    // during compaction. A later receipt never means success or permission.
    if (row.at < closing.seq && (row.kind === 'recovery' || row.later === null || row.later > open.seq)) rows.push(row);
  }
  for (const ref of refs) {
    const event = at(ref);
    if (!event) { partial = true; continue; }
    if (!['user/message', 'assistant/message', 'tool/result', 'system/message', 'developer/message'].includes(event.type)) return unknown();
    if (event.type !== 'tool/result' || event.surfaceOp === 'append') continue;
    const link = prune(at, ref);
    if (link) pruned.push(link); else partial = true;
  }
  if (rows.length + pruned.length > maxRows) return { kind: 'limit' };
  return { kind: 'ready', version: 1, first, last, start: open.seq, summary: summary.seq,
    end: closing.seq, count: refs.length, partial, rows: rows.sort((a, b) => a.at - b.at), pruned };
}

function authorize(ctx, sid) {
  const peer = ctx.invocation?.peer;
  check(peer?.principal?.kind === 'owner' && !ctx.invocation.signal?.aborted && !peer.signal?.aborted);
  const registry = ctx.workspaceRegistry;
  check(session(sid) && !registry.archivedSessionIds.includes(sid)
    && ctx.remoteAccess.allows({ kind: 'session', id: sid }));
  const matches = registry.list().filter(w => w.sessionIds.includes(sid));
  const [workspace] = matches;
  check(matches.length === 1 && ctx.remoteAccess.allows({ kind: 'workspace', id: workspace.id })
    && workspace.getSessionHeaders().some(h => h.id === sid && !['side', 'subagent'].includes(h.origin)));
  return workspace.id;
}

function pending(ctx, sid) {
  try {
    // This service exposes the event type and Agent only. It is not an
    // individual permission lookup. Never infer an approval ID from counts.
    return ctx.typertGateway.getPendingRemoteEvents().filter(e =>
      e.agentId === sid && e.event === 'approval/request').length;
  } catch { return null; }
}

export async function sample(ctx, sid, first, last) {
  try {
    const workspaceId = authorize(ctx, sid);
    check(seq(first) && seq(last) && first <= last);
    if (last - first >= maxEntries) return { kind: 'limit' };
    // Use only an already attached Host Session. A cold read could load an
    // entire log or synthesize closers, so never initiate one from this pane.
    const live = ctx.sessions.get(sid);
    check(live?.header.id === sid && live.header.isSeeded === false && live.inheritedEventCount === 0
      && live.seq === last + 1);
    const data = live.readonlyView();
    const events = await data.readEvents(first, last + 1);
    const current = ctx.sessions.get(sid);
    check(authorize(ctx, sid) === workspaceId && current?.seq === last + 1 && current.readonlyView() === data);
    const cut = project(events, first, last);
    if (cut.kind !== 'ready') return cut;
    const result = { ...cut, pending: pending(ctx, sid) };
    return valid(result) ? result : unknown();
  } catch { return unknown(); }
}
