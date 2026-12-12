// A generated 8×8 solid-colour, 8-bit RGBA PNG. No files or real conversations.
export const png = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR4nGNQSL73Hx9mGBkKAAKamAEGBiikAAAAAElFTkSuQmCC';
export function sample(count = 202) {
  const image = url => ({ type: 'image_url', image_url: { url } });
  const messages = Array.from({ length: count }, (_, i) => ({
    id: 'source-msg-' + i, parent_id: i === 0 ? null : 'source-msg-' + (i - 1),
    role: i % 2 ? 'assistant' : 'user', status: 'complete', content: 'Branch line ' + i, parts: [],
    widget: null, metadata: { approval: 'IGNORED-APPROVAL', key: 'IGNORED-KEY' },
  }));
  messages[0].content = [
    { type: 'text', text: 'Branch line 0\nAPI_key=IGNORED-SECRET' },
    image('data:image/png;base64,' + png), image(''),
  ];
  messages[1].tool_logs = [{ body: 'IGNORED-TOOL', approval: 'IGNORED-PERMISSION' }];
  // A selected child before its parent in file order; a different, incomplete
  // sibling comes LAST and holds unsupported data which must never be decoded.
  const last = messages.pop();
  messages.splice(1, 0, last);
  messages.push({ id: 'off-path', parent_id: 'source-msg-0', role: 'assistant',
    status: 'running', content: 'IGNORED-OTHER-BRANCH' });
  const record = { id: 'source-chat', title: 'Synthetic review', current_node_id: last.id, messages,
    model_reference: 'IGNORED-LEGACY-MODEL', system_prompt_id: 'IGNORED-SYSTEM', metadata: { path: 'IGNORED-PATH' } };
  return {
    version: 'rumi.conversation-store.v1', profile_id: 'old-fixture', revision: 7,
    conversations: {
      'source-chat': record,
      broken: { ...record, id: 'broken', current_node_id: 'absent' },
      unsupported: { ...record, id: 'unsupported', messages: messages.map((m, i) => i ? m : { ...m,
        content: [{ type: 'text', text: 'IGNORED-OTHER-CHAT' }, image('https://invalid.invalid/example.png')] }) },
    },
  };
}
