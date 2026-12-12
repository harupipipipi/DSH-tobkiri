(() => {
  const pkg = 'dsh-tobkiri-failed-response-text';
  const key = 'tobkiri-failed-response-text';
  const coordinate = n => Number.isSafeInteger(n) && n >= 0;
  const matches = new Set(['turn/start', 'step/start', 'assistant/attempt', 'assistant/message',
    'llm/retry', 'llm/retry-started', 'step/end', 'turn/end']);
  const runs = new Set(['text-chunks', 'reasoning-chunks', 'tool-call-chunks']);
  const chunks = new Set(['block-start', 'block-end', 'text-delta', 'reasoning-delta',
    'tool-call-delta', 'finish', 'usage']);

  // Gate the whole candidate, not isolated deltas: headers and inline tags
  // can straddle chunk or block boundaries. Never print a provider diagnostic.
  function unsafe(text) {
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uD800-\uDFFF]/u.test(text)) return true;
    const normalized = text.normalize('NFKC');
    if (/\b(?:bearer|basic|api[-_ ]?key|authorization)\s+\S/i.test(normalized)) return true;
    const tight = normalized.replace(/\s/gu, '');
    return /(?:authorization|api[-_]?key|access[-_]?key|token|password|passwd|secret|cookie|credentials?|sessionid|アクセスキー|パスワード)["']?[:=]/i.test(tight)
      || /\b(?:sk-|gh[pousr]_|github_pat_|AKIA|ASIA|xox[baprs]-|AIza)[\w-]{5,}/i.test(normalized)
      || /-----BEGIN[^-]*PRIVATEKEY|eyJ[\w-]+\.[\w-]+\.[\w-]+|(?:https?|ftp):\/\/[^/]+@/i.test(tight)
      || /<!--|<\/?(?:think(?:ing)?|analysis|reasoning|tool[_-]?(?:call|result)|function[_-]?call)|<\|(?:channel|analysis|tool|assistant)/i.test(tight);
  }

  // Mirror only text-delta and completed text blocks. Do not expand the
  // stream: the generic expander would also read reasoning and tool arguments.
  function publicText(stream) {
    if (!Array.isArray(stream) || stream.length > 4096) return null;
    const blocks = new Map();
    let length = 0, members = 0, finished = false;
    for (const row of stream) {
      if (finished || !row) return null;
      const raw = row.type === 'chunk' ? row.chunk : null;
      if (row.type === 'chunk') {
        if (!Number.isSafeInteger(row.time) || !chunks.has(raw?.type)) return null;
      } else if (!runs.has(row.type)) return null;
      if (raw?.type === 'usage') continue;
      if (raw?.type === 'finish') {
        if (raw.reason?.kind !== 'error') return null;
        finished = true;
        continue;
      }
      const index = raw ? raw.index : row.index;
      if (!coordinate(index) || index >= 256) return null;
      const type = raw?.type ?? row.type;
      let kind;
      if (type === 'block-start') kind = raw.blockType;
      else if (type === 'block-end') kind = raw.block?.type;
      else if (type === 'text-chunks' || type === 'text-delta') kind = 'text';
      else if (type === 'reasoning-chunks' || type === 'reasoning-delta') kind = 'reasoning';
      else if (type === 'tool-call-chunks' || type === 'tool-call-delta') kind = 'tool-call';
      else return null;
      if (!['text', 'reasoning', 'tool-call'].includes(kind)) return null;
      const prior = blocks.get(index);
      if (prior && (prior.kind !== kind || prior.closed || type === 'block-start')) return null;
      const block = prior ?? { kind, parts: [], closed: false };
      blocks.set(index, block);
      if (type === 'block-end') block.closed = true;
      if (kind !== 'text' || type === 'block-start') continue;

      let parts;
      if (type === 'text-chunks') {
        parts = row.texts;
        if (!Number.isSafeInteger(row.time0) || !Array.isArray(parts) || !parts.length || (members += parts.length) > 65536
          || !Array.isArray(row.dt) || row.dt.length !== parts.length - 1 || !row.dt.every(Number.isSafeInteger)) return null;
      } else if (type === 'block-end') {
        if (block.parts.length) {
          if (block.parts.join('') !== raw.block.text) return null;
          continue; // The same text was already visible as deltas.
        }
        parts = [raw.block.text];
      } else {
        parts = [raw.text];
      }
      for (const part of parts) {
        if (typeof part !== 'string' || (length += part.length) > 65536) return null;
        if (part.length) block.parts.push(part);
      }
    }
    const parts = [...blocks.keys()].sort((a, b) => a - b)
      .map(index => blocks.get(index).parts.join('')).filter(Boolean);
    const text = parts.join('\n\n');
    if (!text.trim() || unsafe(text) || (parts.length > 1 && unsafe(parts.join('')))) return null;
    return text;
  }

  function failedAttempt(context, scope, previous) {
    if (scope !== 'turn' || !context.state?.failed || context.start?.event.type !== 'turn/start') return null;
    const { turn, endSeq } = context.state;
    const history = context.matches;
    // Among registered events, only a terminal failed settlement immediately
    // before the last step/end qualifies. Never fall back to a previous try.
    const end = history.at(-1)?.event;
    const close = history.at(-2)?.event;
    const candidate = history.at(-3)?.event;
    if (end?.type !== 'turn/end' || end.seq !== endSeq || end.data.reason?.kind !== 'error'
      || close?.type !== 'step/end' || candidate?.type !== 'assistant/attempt'
      || ![candidate.seq, close.seq, endSeq].every(coordinate)
      || !(candidate.seq < close.seq && close.seq < end.seq)) return null;
    const step = close.data.step;
    if (!coordinate(step) || close.data.turn !== turn || candidate.data.turn !== turn
      || candidate.data.step !== step || end.data.turn !== turn || context.start.event.data.turn !== turn) return null;
    const start = history.findLast(m => m.event.type === 'step/start')?.event;
    if (!start || start.data.turn !== turn || start.data.step !== step
      || ![start.seq, context.start.event.seq].every(coordinate)
      || !(context.start.event.seq < start.seq && start.seq < candidate.seq)) return null;
    const text = publicText(candidate.data.stream);
    if (text && previous?.key === key && previous.turn === turn && previous.value.endSeq === endSeq
      && previous.value.step === step && previous.value.text === text) return previous;
    return text === null ? null : { kind: 'turn', turn, key, value: { text, step, endSeq } };
  }

  const definition = {
    kind: key,
    match(event) {
      if (!matches.has(event.type) || !coordinate(event.data?.turn)) return null;
      return { id: String(event.data.turn), role: event.type === 'turn/start' ? 'start' : 'update' };
    },
    start(_context, { event }) { return { turn: event.data.turn }; },
    update({ state }, { event }) {
      if (event.type !== 'turn/end') return state;
      return { turn: state.turn, failed: event.data.reason?.kind === 'error', endSeq: event.seq };
    },
    publication: ({ event }) => event.type === 'turn/end' ? 'immediate' : 'none',
    buildLocationData: failedAttempt,
  };
  if (typeof window === 'undefined') { module.exports = { publicText, definition }; return; }

  window.__ModuleLoader__.load({
    id: pkg,
    factory(require) {
      const React = require('react');
      const h = React.createElement;
      function Card({ text }) {
        const [status, setStatus] = React.useState('');
        async function copy() {
          setStatus('コピー中…');
          try {
            await navigator.clipboard.writeText(text);
            setStatus('コピーしました');
          } catch {
            setStatus('コピーできません。本文を選択してコピーしてください。');
          }
        }
        return h('section', { 'aria-label': '途中で失敗した応答', style: {
          borderInlineStart: '3px solid #bf862d', padding: '4px 14px', marginBlock: 10, color: 'inherit',
        } },
        h('strong', { style: { fontWeight: 600 } }, '途中で失敗 · 未完了'),
        h('p', { style: { fontSize: 13, opacity: 0.8, marginBlock: 4 } },
          '最後の試行で表示された本文です。次の入力には追加されません。'),
        h('pre', { style: { maxHeight: '20rem', overflow: 'auto', font: 'inherit', whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere', marginBlock: 10, userSelect: 'text' } }, text),
        h('button', { type: 'button', onClick: copy, disabled: status === 'コピー中…',
          style: { border: '1px solid GrayText', borderRadius: 8, padding: '4px 10px', cursor: 'pointer' } },
        '途中の本文をコピー'),
        h('span', { role: 'status', style: { marginInlineStart: 8, fontSize: 13 } }, status));
      }
      function Tail({ turn, sessionId }) {
        const value = turn.data.get(key);
        if (!value || turn.status !== 'closed' || turn.end?.data.reason?.kind !== 'error'
          || turn.end.seq !== value.endSeq || turn.steps.at(-1)?.step !== value.step) return null;
        return h(Card, { key: sessionId + ':' + value.endSeq, text: value.text });
      }
      return {
        inject: ['remote', 'uiConversation', 'slots'],
        apply(ctx) {
          if (!ctx.remote.$host.isLoopback) return;
          ctx.uiConversation.events.register(definition);
          const name = 'conversation.chat.turnTail';
          ctx.slots.inject(name, () => ctx.slots.register({ name, id: key, order: 30 }, Tail));
        },
      };
    },
  });
})();
