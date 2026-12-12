// Synthetic identifiers only. None is a real account, path or credential.
export const reply = () => ({
  kind: 'rumi.defaultspack.conversation_share', schema_version: 2, created_at: 1700000000000,
  source: { pack_id: 'defaultspack', conversation_id: 'synthetic-a1', title: 'Synthetic review', share_token: null },
  conversation: { schema_version: 1, updated_at: 1700000000000, conversation: {
    id: 'synthetic-a1', settings: { permission: 'IGNORED-PERMISSION' },
    model: 'IGNORED-SOURCE-MODEL', messages: [
      { role: 'assistant', content: 'IGNORED-SYSTEM', metadata: { shared_historical_record: true, shared_original_role: 'system' } },
      { role: 'user', id: 'old-1', content: 'First line\nAPI_key=IGNORED-SECRET', metadata: { shared_historical_record: true } },
      { role: 'tool', content: 'IGNORED-TOOL', metadata: { shared_historical_record: true } },
      { role: 'assistant', id: 'old-2', content: [{ type: 'text', text: 'First answer' }],
        tool_logs: [{ historical: true, inert: true, summary: 'IGNORED-LOG', approval: 'IGNORED-APPROVAL' }],
        metadata: { shared_historical_record: true, authorization: 'IGNORED-AUTH' } },
      { role: 'user', id: 'old-3', content: 'Next question', metadata: { shared_historical_record: true } },
      { role: 'agent', id: 'old-4', content: 'Final answer', metadata: { shared_historical_record: true } },
    ],
  } },
  assets: { included: [], omitted: [{ type: 'attachment', name: 'notes.txt', message_index: 1, reason: 'not_included' }],
    missing_policy: 'warn_and_continue' },
  preview: { target_type: 'conversation', message_count: 6, content_trust: 'untrusted_passive_history' },
  provenance: { source_pack: 'defaultspack', source_conversation_id: 'synthetic-a1', target_type: 'conversation',
    created_at: 1700000000000, model: { source_model: 'IGNORED-MODEL', policy: 'reference_only_never_activated' } },
  security: { redacted: true, visibility: 'local', permissions: { read: true, import: true, continue: true },
    expires_at: null, import_modes: ['read_only', 'continue_copy'],
    copy_policy: 'always_new_conversation_and_message_ids', attachment_policy: 'exclude_all_attachments',
    tool_policy: 'historical_records_inert' },
});
