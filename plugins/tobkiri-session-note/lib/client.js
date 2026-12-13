// A plain DSH client module. React is supplied by the shared web module table.
window.__ModuleLoader__.load({
  id: 'tobkiri-session-note',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const id = 'tobkiri-session-note';

    async function request(sessionId, operation) {
      const response = await fetch('/tobkiri/session-note', {
        method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, ...operation }),
        signal: AbortSignal.timeout(10000),
      });
      const conflict = operation.op === 'save' && response.status === 409;
      if (!response.ok && !conflict) throw Error('note unavailable');
      const note = await response.json();
      if (typeof note?.text !== 'string' || !Number.isSafeInteger(note.revision) || note.revision < 0) {
        throw Error('invalid note');
      }
      if (operation.op === 'save' && !conflict &&
          (note.revision !== operation.revision + 1 || note.text !== operation.text)) throw Error('save not confirmed');
      return { note, conflict };
    }

    // One store per Session, shared even when two panes show the same note.
    // Keep failed edits in memory if sessionStorage is full or disabled.
    function editor(sessionId, release) {
      const key = id + ':' + sessionId;
      const listeners = new Set();
      let state = { saved: null, value: '', draftBase: null, busy: false, message: '' };
      function notify(patch) {
        state = { ...state, ...patch };
        for (const listener of listeners) listener();
      }
      function prune() {
        if (!listeners.size && !state.busy && state.draftBase === null) release();
      }
      function remember(base, text) {
        try {
          if (base === null) sessionStorage.removeItem(key);
          else sessionStorage.setItem(key, JSON.stringify({ base, text }));
        } catch { /* The live editor is retained while dirty. */ }
      }
      function recover() {
        if (state.draftBase !== null) return { base: state.draftBase, text: state.value };
        try {
          const draft = JSON.parse(sessionStorage.getItem(key));
          if (Number.isSafeInteger(draft?.base) && draft.base >= 0 && typeof draft.text === 'string') return draft;
        } catch { /* A clean load still works without browser storage. */ }
      }
      function accept(saved) {
        remember(null);
        notify({ saved, value: saved.text, draftBase: null, unconfirmed: '', message: '', error: '' });
      }
      async function run(save) {
        if (state.busy || (save && state.unconfirmed)) return;
        const operation = save ? { op: 'save', revision: state.saved.revision, text: state.value } : { op: 'read' };
        notify({ busy: true, message: '', error: '' });
        try {
          const { note: latest, conflict } = await request(sessionId, operation);
          const draft = conflict ? { text: operation.text, base: operation.revision } : save ? null : recover();
          if (!draft || (!conflict && latest.revision && draft.text === latest.text)) {
            accept(latest);
          } else {
            // A newer stored revision is NOT a new base for the draft. Only
            // an explicit choice in the conflict UI can save against it.
            remember(draft.base, draft.text);
            notify({ saved: latest, value: draft.text, draftBase: draft.base, unconfirmed: '',
              message: conflict ? '保存が競合しました' : '未保存の下書きを復元しました' });
          }
        } catch {
          // Even an HTTP error may arrive after the write has committed.
          // Re-read this Session before offering to discard or resubmit the draft.
          if (!save) {
            notify({ unconfirmed: state.unconfirmed || '保存版未確認', error: 'メモを読み込めませんでした。' });
          } else {
            notify({ unconfirmed: '保存結果未確認', error: '保存結果を確認できません。入力を残したまま再読み込みしてください。' });
          }
        } finally {
          notify({ busy: false });
          prune();
        }
      }
      return {
        subscribe(listener) {
          listeners.add(listener);
          if (listeners.size === 1) void run(false);
          return () => { listeners.delete(listener); queueMicrotask(prune); };
        },
        snapshot: () => state,
        edit(value) {
          if (state.busy || !state.saved) return;
          const draftBase = !state.unconfirmed && value === state.saved.text ? null : state.draftBase ?? state.saved.revision;
          remember(draftBase, value);
          notify({ value, draftBase, message: '', error: '' });
        },
        cancel: () => { if (!state.busy && !state.unconfirmed) accept(state.saved); },
        reload: () => run(false),
        save: () => run(true),
      };
    }

    function Note({ store, visible }) {
      const { saved, value, draftBase, busy, error, message, unconfirmed } = React.useSyncExternalStore(store.subscribe, store.snapshot);
      const area = React.useRef(null);
      const loaded = saved !== null;
      React.useEffect(() => {
        if (visible && loaded) area.current?.focus({ preventScroll: true });
      }, [visible, loaded]);
      const button = (label, onClick, disabled = false) => h('button', {
        type: 'button', onClick, disabled: busy || disabled,
        style: { font: 'inherit', padding: '6px 12px', borderRadius: 8, border: '1px solid #8886', cursor: 'pointer' },
      }, label);
      if (!loaded) return error
        ? h('div', { role: 'alert' }, error, button('再読み込み', store.reload))
        : h('p', { role: 'status' }, '読み込み中…');

      const conflict = !unconfirmed && draftBase !== null && draftBase !== saved.revision;
      const invalid = value.length > 65536 || value.includes('\0');
      const status = busy ? '処理中…' : unconfirmed || message ||
        (draftBase !== null ? '未保存' : saved.revision ? '保存済み' : '新規メモ');
      return h('section', { 'aria-label': '会話メモ', style: {
        display: 'flex', flexDirection: 'column', gap: 12, padding: 16, boxSizing: 'border-box',
        height: '100%', minWidth: 0, overflow: 'auto', fontSize: 14,
      } },
      h('div', { role: 'status' }, status, ' ・ この会話だけに保存'),
      h('textarea', {
        ref: area, 'aria-label': 'メモ本文', placeholder: 'ここから書き始める…',
        value, readOnly: busy, onChange: event => store.edit(event.target.value),
        style: { boxSizing: 'border-box', width: '100%', flex: 1, minHeight: 120, resize: 'none',
          border: '1px solid #8886', borderRadius: 10, padding: 12, font: 'inherit', lineHeight: 1.7,
          color: 'inherit', background: 'transparent' },
      }),
      (error || invalid) && h('p', { role: 'alert' }, error || '65,536文字以内で、ヌル文字を含まないメモにしてください。'),
      conflict && h('div', null,
        h('p', { role: 'alert' }, '別の画面で更新されました。保存版を確認して選んでください。'),
        h('pre', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 140, overflow: 'auto' } },
          saved.text || '（空のメモ）')),
      h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
        unconfirmed ? button('再読み込み', store.reload) :
          button(conflict ? '自分の入力で更新' : '保存', store.save, invalid || (saved.revision > 0 && draftBase === null)),
        !unconfirmed && draftBase !== null && button(conflict ? '保存版を使う' : 'キャンセル', store.cancel)));
    }

    function apply(ctx) {
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) return;
      ctx.inject(['sidebarRightTabs', 'slots'], scope => {
        const editors = new Map();
        function Body({ sessionId, useTabInfo }) {
          const { tab } = useTabInfo();
          if (!editors.has(sessionId)) editors.set(sessionId, editor(sessionId, () => editors.delete(sessionId)));
          return h(Note, { key: sessionId, store: editors.get(sessionId), visible: tab.visible });
        }
        scope.effect(() => scope.sidebarRightTabs.register({
          id, kind: id, title: () => '会話メモ',
          guide: [{ id: 'note', order: 30, title: () => '会話メモ', description: () => 'この会話にメモを残す' }],
        }), id + '.type');
        const name = 'sidebar.right.pane.tab';
        scope.effect(() => scope.slots.inject(name, () => scope.slots.register({ name, key: id }, Body)), id + '.body');
      });
    }
    return { inject: [], apply };
  },
});
