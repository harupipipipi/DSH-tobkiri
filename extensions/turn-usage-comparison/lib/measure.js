import contract from './client.cjs';

const { seq, session, valid, thresholds, maxEvents, maxTurns } = contract;
const check = condition => { if (!condition) throw Error('Unverifiable range'); };
const reasons = ['completed', 'aborted', 'blocked', 'error', 'max-tokens', 'interrupted'];
const cancellation = ['user', 'parent', 'hook', 'disposed', 'legacy'];
const scoped = new Set(['step/start', 'step/end', 'assistant/attempt', 'assistant/message',
  'llm/retry', 'llm/retry-started', 'tool/call', 'tool/result']);

// Only top-level, explicitly reported totals. No stream scan, route pricing,
// character conversion, partial bucket estimate or missing-data-as-zero.
function knownTotal(usage) {
  if (!usage || !seq(usage.totalTokens) || !seq(usage.inputTokens) || !seq(usage.outputTokens)) return null;
  const { inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens } = usage;
  if (![cacheReadTokens, cacheWriteTokens, reasoningTokens].every(n => n === undefined || seq(n))
    || (reasoningTokens !== undefined && reasoningTokens > outputTokens)) return null;
  const known = inputTokens + outputTokens + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0);
  if (known > totalTokens || (cacheReadTokens !== undefined && cacheWriteTokens !== undefined && known !== totalTokens)) return null;
  return totalTokens;
}

function start(turn, first) {
  return {
    turn, first, last: first, reason: 'open', cancel: null, elapsed: null,
    steps: 0, closed: 0, messages: 0, attempts: 0, cut: 0, retryWait: 0, retryEdge: 0,
    tools: 0, linked: 0, skipped: 0, uncertain: 0, missing: 0, noStart: 0,
    peak: 0, tokens: 0, samples: 0,
  };
}

// Work only on metadata from one consecutively numbered interval. Never
// access a message, stream, call id, arguments, provider, route, result body,
// error text or tool-private metadata. Rows preserve native order.
export function scan(events, first, last, cursor, limits) {
  check([first, last, cursor].every(seq) && first <= last && last <= cursor && thresholds(limits));
  if (last - first >= maxEvents) return { kind: 'limit' };
  check(Array.isArray(events) && events.length === last - first + 1 && events[0]?.type === 'turn/start');
  const rows = [], pending = new Set();
  const marks = { seconds: null, models: null, tools: null };
  let duration = 0, models = 0, tools = 0;
  let row, step, hasMessage, started, clockValid;
  let latestTime = 0;
  for (const [index, event] of events.entries()) {
    const { type, seq: at, time } = event;
    check(at === first + index);
    if (type === 'turn/start') {
      if (rows.length === maxTurns) return { kind: 'limit' };
      const turn = event.data.turn;
      check(!row && seq(turn) && turn > 0 && (!rows.length || turn === rows.at(-1).turn + 1));
      row = start(turn, at);
      rows.push(row);
      started = time;
      clockValid = true;
    }
    // Keep the high-water mark across turn boundaries and intervening events.
    // A reversed clock cannot make the same time eligible for a second sum.
    const ordered = seq(time) && time >= latestTime;
    if (ordered) latestTime = time;
    if (row) {
      row.last = at;
      clockValid = clockValid && ordered;
    }
    if (type === 'turn/end') {
      check(row && !step && event.data.turn === row.turn);
      const reason = event.data.reason;
      row.reason = reasons.includes(reason.kind) ? reason.kind : 'other';
      if (row.reason === 'aborted') {
        const kind = reason.reason?.kind;
        row.cancel = cancellation.includes(kind) ? kind : 'other';
      }
      // Restoration stamps synthetic closers with the last event's time.
      // It's not an observed finish, so don't give it a duration.
      if (clockValid && !['interrupted', 'other'].includes(row.reason)) {
        row.elapsed = time - started;
        duration += row.elapsed;
        check(seq(duration));
        if (limits.seconds && duration >= limits.seconds * 1000) marks.seconds ??= at;
      }
      row = undefined;
      continue;
    }
    if (!scoped.has(type)) continue;
    // Compaction, pruning and similar replacements cite existing history;
    // they are not new dispatches or new settlements.
    if (type === 'tool/result' || type === 'assistant/message') {
      if (event.surfaceOp?.op === 'replace') continue;
      check(event.surfaceOp === 'append');
    }
    check(row && event.data.turn === row.turn);
    if (type === 'step/start') {
      check(!step && event.data.step === row.steps + 1);
      step = ++row.steps;
      hasMessage = false;
      continue;
    }
    check(step && event.data.step === step);
    switch (type) {
      case 'step/end':
        row.closed++;
        row.missing += pending.size;
        pending.clear();
        step = undefined;
        break;
      case 'assistant/attempt':
      case 'assistant/message': {
        if (type === 'assistant/attempt') row.attempts++;
        else {
          // Like session-stats, settle the assembled message only once per step.
          // A duplicate must not add usage, claim a missing sample or mark a crossing.
          if (hasMessage) break;
          hasMessage = true;
          row.messages++;
          if (event.data.interrupted === true) row.cut++;
          const total = knownTotal(event.data.usage);
          if (total !== null) {
            row.samples++;
            row.tokens += total;
            check(seq(row.tokens));
          }
        }
        models++;
        if (limits.models && models >= limits.models) marks.models ??= at;
        break;
      }
      case 'llm/retry': row.retryWait++; break;
      case 'llm/retry-started': row.retryEdge++; break;
      case 'tool/call':
        row.tools++;
        pending.add(at);
        row.peak = Math.max(row.peak, pending.size);
        tools++;
        if (limits.tools && tools >= limits.tools) marks.tools ??= at;
        break;
      case 'tool/result': {
        const code = event.data.error?.code;
        if (code === 'TOOL_NOT_STARTED' && event.sourceEventSeqs === undefined) {
          row.noStart++;
          break;
        }
        const refs = event.sourceEventSeqs;
        check(Array.isArray(refs) && refs.length === 1 && pending.delete(refs[0]));
        if (code === 'TOOL_OUTCOME_UNKNOWN') row.uncertain++;
        else if (code === 'ABORTED_BEFORE_DISPATCH') row.skipped++;
        else {
          check(code !== 'TOOL_NOT_STARTED');
          row.linked++; // Includes errors and policy refusals. Never success.
        }
        break;
      }
    }
  }
  if (row) {
    check(last === cursor);
    row.missing += pending.size;
  } else check(rows.at(-1).last === last);
  const report = { kind: 'ready', rows, limits, marks };
  check(valid(report));
  return report;
}

function authorize(ctx, sid) {
  const peer = ctx.invocation?.peer;
  check(peer?.principal?.kind === 'owner' && !ctx.invocation.signal?.aborted && !peer.signal?.aborted);
  check(session(sid) && ctx.remoteAccess.allows({ kind: 'session', id: sid })
    && !ctx.workspaceRegistry.archivedSessionIds.includes(sid));
  const matches = ctx.workspaceRegistry.list().filter(w => w.sessionIds.includes(sid));
  const [workspace] = matches;
  check(matches.length === 1 && ctx.remoteAccess.allows({ kind: 'workspace', id: workspace.id })
    && workspace.getSessionHeaders().some(h => h.id === sid && h.origin === undefined));
  return workspace.id;
}

export async function measure(ctx, sid, first, last, cursor, limits) {
  try {
    const workspace = authorize(ctx, sid);
    check([first, last, cursor].every(seq) && first <= last && last <= cursor && thresholds(limits));
    if (last - first >= maxEvents) return { kind: 'limit' };
    // No cold open, child traversal, flush, command, activation or extra store.
    const live = ctx.sessions.get(sid);
    check(live?.header.id === sid && live.header.origin === undefined && live.header.parentSession === undefined
      && (live.header.delegationDepth ?? 0) === 0 && live.header.isSeeded === false
      && live.inheritedEventCount === 0 && live.seq === cursor + 1);
    const view = live.readonlyView();
    const events = await view.readEvents(first, last + 1);
    check(authorize(ctx, sid) === workspace && ctx.sessions.get(sid) === live
      && live.readonlyView() === view && live.seq === cursor + 1);
    return scan(events, first, last, cursor, limits);
  } catch {
    return { kind: 'unknown' };
  }
}
