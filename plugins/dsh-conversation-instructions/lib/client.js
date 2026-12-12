window.__ModuleLoader__.load({
  id: 'dsh-tobkiri-conversation-instructions',
  factory(require) {
    const R = require('react');
    const h = R.createElement;
    const key = 'tobkiriConversationInstructions';
    const css = [
      '.tci46{font:13px/1.5 system-ui,sans-serif;min-width:0;padding:3px 8px;color:inherit}',
      '.tci46 button{border-radius:8px;padding:4px 9px;font:inherit;border:1px solid #8993a966;cursor:pointer;color:inherit}',
      '.tci46 button:disabled{opacity:.5;cursor:default}.tci46 button:hover{background:#8491aa24}',
      '.tci46 button.primary{background:#3057c9;color:white}.tci46 button:focus-visible{outline:2px solid #698afa}',
      '.tci46 .box{padding:10px;border:1px solid #8993a966;border-radius:12px;max-height:40dvh;overflow:auto}',
      '.tci46 .bar{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.tci46 p{margin:4px 0;overflow-wrap:anywhere}',
      '.tci46 textarea{display:block;box-sizing:border-box;width:100%;min-height:68px;padding:6px 8px;margin:6px 0;border-radius:7px;',
      'background:transparent;border:1px solid #8993a988;color:inherit;font:inherit;resize:vertical}',
      '.tci46 [role=alert]{border-inline-start:3px solid #dc8d25;padding-inline:8px}',
    ].join('');

    function Editor({ view, change }) {
      const [draft, set] = R.useState(null);
      const [pending, wait] = R.useState(false);
      const [error, warn] = R.useState('');
      const conflict = draft && draft.base !== view.revision;
      function edit() { set({ base: view.revision, text: view.text || '' }); warn(''); }
      function close() { if (!pending) { set(null); warn(''); } }
      async function commit(clear) {
        if (pending || conflict) return;
        wait(true);
        try {
          const ok = await change(draft.base, clear ? null : draft.text.trim());
          if (ok) set(null);
          else warn('変更を確認できませんでした。最新の版を確認してからやり直してください。');
        } catch {
          warn('保存結果が不明です。接続後に最新の版を確認してください。');
        } finally {
          wait(false);
        }
      }
      const button = (label, click, disabled = false, className) =>
        h('button', { onClick: click, disabled: pending || disabled, type: 'button', className }, label);
      const stamp = '会話の指示 v' + view.revision + (view.text ? '・有効' : '・未設定');
      return h('section', { className: 'tci46', 'aria-label': 'この会話のユーザー指示' },
        h('style', null, css),
        !draft ? button(stamp, edit) : h('div', { className: 'box' },
          h('strong', null, stamp),
          h('p', null, '対象はこの会話のみ：', h('bdi', null, view.id)),
          h('p', null, '次に本人が始めるターンから、毎回通常のユーザー入力として渡します。進行中の要求や権限は変わりません。'),
          view.last && h('p', null, '直近の反映：ターン ' + view.last.turn + ' / v' + view.last.revision),
          h('p', null, '変更内容は会話の履歴に残ります。秘密情報は入力しないでください。'),
          h('textarea', { 'aria-label': '会話の指示を編集', value: draft.text, disabled: pending,
            maxLength: 1000, placeholder: '例：回答では先に結論を書いてください。',
            onChange: e => set({ ...draft, text: e.target.value }),
            onKeyDown: e => { e.stopPropagation(); if (e.key === 'Escape') close(); } }),
          conflict && h('p', { role: 'alert' }, '別の変更があります。編集中の v' + draft.base + ' からは保存できません。'),
          error && h('p', { role: 'alert' }, error),
          h('div', { className: 'bar' },
            button('保存', () => commit(false), conflict || !draft.text.trim() || draft.text.trim() === view.text, 'primary'),
            button('解除', () => commit(true), conflict || !view.text),
            (conflict || error) && button('最新の内容に戻す', edit),
            button('閉じる', close))));
    }

    function Dock({ useProjection, useWritable, change, scope }) {
      const view = useProjection(key);
      const writable = useWritable(allowed => allowed);
      if (!writable || !view || view.id !== scope) return null;
      return h(Editor, { key: view.id, view, change });
    }

    return {
      inject: ['slots', 'sessions', 'remote', 'remote.commands', 'remoteAccess'],
      apply(ctx) {
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock', id: 'tobkiri-conversation-instructions', order: 46,
          inject: id => {
            const binding = ctx.sessions.binding(id);
            const writable = ctx.remoteAccess.source('session', id, 'commands/execute');
            return {
              scope: id, hooks: { writable },
              async change(expected, text) {
                const current = binding?.session.projections.faceOf(key).getSnapshot();
                if (!writable.getSnapshot() || ctx.sessions.binding(id) !== binding ||
                    current?.id !== id || current.revision !== expected) return false;
                const line = '/conversation-note ' + (text === null ? 'clear ' + expected : 'set ' + expected + ' ' + text);
                const response = await ctx.remote.commands.execute(id, line, []);
                return response.ok && response.value?.result.kind === 'success';
              },
            };
          },
        }, Dock));
      },
    };
  },
});
