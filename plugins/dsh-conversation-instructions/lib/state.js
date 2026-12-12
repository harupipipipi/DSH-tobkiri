export const key = 'tobkiriConversationInstructions';
export const command = 'conversation-note';
export const source = 'tobkiri-conversation-instructions';
export const limit = 1000;

// The successful pair of native command events is the durable edit. A rejected
// command, an abandoned run or an inherited fork prefix never changes the value.
export function parse(raw) {
  if (typeof raw !== 'string') return;
  const match = /^(set|clear) (0|[1-9]\d*)(?: ([\s\S]+))?$/.exec(raw.trim());
  if (!match || !Number.isSafeInteger(+match[2])) return;
  const text = match[3]?.trim();
  if (match[1] === 'clear' ? text !== undefined : !text || text.length > limit || text.includes('\0')) return;
  return { expected: +match[2], text: text ?? null };
}

export function init(header, cut = 0) {
  return {
    cut, pending: null, snapshot: null, entry: null,
    view: { id: header.id, revision: 0, text: null, last: null },
  };
}

// Persisted discriminator for successful edits, including during log replay.
// Keep this spelling stable: a scoped command can shadow the same global name.
export function receipt({ expected, text }) {
  return 'この会話のユーザー指示 v' + (expected + 1) + (text === null ? ' を解除しました。' : ' を保存しました。')
    + '次に本人が始めるターンから反映します。';
}

export function fold(state, event) {
  const { type, data, seq } = event;
  const { view, pending, cut } = state;
  const owned = seq >= cut;
  if (type === 'user/message' && data.source?.kind === source) {
    // The only node we can retire is our *own* separate user-role contribution.
    // Normal user input, assistant replies and compaction summaries are not ours.
    if (event.surfaceOp !== 'append' || data.role !== 'user' ||
        data.content.length !== 1 || data.content[0].type !== 'text') return state;
    const { turn, revision, sessionId } = data.source;
    if (!owned) return { ...state, entry: seq };
    const snap = state.snapshot;
    if (!snap || snap.turn !== turn || snap.revision !== revision || sessionId !== view.id ||
        snap.text !== data.content[0]?.text) return state;
    return { ...state, entry: seq, view: { ...view, last: { turn, revision } } };
  }
  if (type === 'user/message' && data.source?.kind === source + '-retired' &&
      event.surfaceOp?.startSeq === state.entry) return { ...state, entry: null };
  if (!owned) return state;
  switch (type) {
    case 'session/end-seed':
      return { ...state, pending: null, snapshot: null };
    case 'command/run': {
      if (pending || data.name !== command || data.source?.kind !== 'user' || data.source.principal !== undefined) break;
      const edit = parse(data.args);
      if (!edit || edit.expected !== view.revision || edit.text === view.text) break;
      return { ...state, pending: { ...edit, id: data.commandId } };
    }
    case 'command/done':
      if (!pending || data.commandId !== pending.id) break;
      if (data.kind !== 'success' || data.text !== receipt(pending)) return { ...state, pending: null };
      return { ...state, pending: null, view: {
        ...view, revision: view.revision + 1, text: pending.text,
      } };
    case 'turn/start':
      return { ...state, snapshot: view.text === null ? null
        : { turn: data.turn, revision: view.revision, text: view.text } };
    case 'turn/end':
      if (state.snapshot) return { ...state, snapshot: null };
  }
  return state;
}

export function answer(state, { commandId, rawInput }) {
  const { view, pending } = state;
  if (!rawInput.trim() || rawInput.trim() === 'show') return {
    kind: 'success', text: 'この会話のユーザー指示 v' + view.revision + '\n' + (view.text ?? '未設定'),
  };
  const edit = parse(rawInput);
  if (!edit) return { kind: 'error',
    text: '/conversation-note set 現在の版番号 指示（1000 文字以内） または clear 現在の版番号' };
  if (!pending || pending.id !== commandId || pending.expected !== edit.expected || pending.text !== edit.text) return { kind: 'error',
    text: '版が古いか、変更がないか、別の保存中です。現在の v' + view.revision + ' を確認してください。' };
  return { kind: 'success', text: receipt(edit) };
}

export function enter(state, turn, batch, decision, createUserMessage) {
  const snap = state.snapshot;
  if (decision.kind !== 'enter' || !snap || snap.turn !== turn) return decision;
  // Browser submissions carry an RPC id. A shared participant has a principal;
  // retries, queued context, tools and autonomous turns have no owner prompt.
  const ownerPrompt = m => m.role === 'user' && m.source?.kind === 'user'
    && typeof m.source.rpcId === 'string' && m.source.rpcId && m.source.principal === undefined
    && m.content.length > 0;
  const human = batch.find(ownerPrompt);
  if (!human) return decision;
  const index = decision.messages.findIndex(m => m.id === human.id && ownerPrompt(m)
    && m.source.rpcId === human.source.rpcId);
  if (index < 0) return decision;
  const instruction = createUserMessage({
    source: { kind: source, sessionId: state.view.id, turn, revision: snap.revision },
    content: [{ type: 'text', text: snap.text }],
  });
  return { ...decision, messages: decision.messages.toSpliced(index, 0, instruction) };
}
