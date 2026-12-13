window.__ModuleLoader__.load({
  id: 'dsh-tobkiri-file-checkpoints',
  factory(require) {
    const R = require('react');
    const h = R.createElement;
    const states = { expired: '期限切れ', restored: '復元済み', uncertain: '適用結果不明',
      ready: '比較可能', incomplete: '未確定・復元不可' };
    const css = [
      '.tcp8{font:13px/1.5 system-ui,sans-serif;padding:3px 8px;min-width:0;overflow-wrap:anywhere}',
      '.tcp8 button,.tcp8 input{font:inherit;color:inherit;border:1px solid #8596ac88;border-radius:7px;padding:4px 9px}',
      '.tcp8 button{cursor:pointer}.tcp8 button:disabled{opacity:.5;cursor:default}.tcp8 button:hover{background:#8998aa22}',
      '.tcp8 button.action{color:white;background:#315ac0}.tcp8 button.danger{color:white;background:#a32e31}',
      '.tcp8 :focus-visible{outline:2px solid #839df6}.tcp8 input[type=text]{width:15em;max-width:100%;background:transparent}',
      '.tcp8 .panel{overflow:auto;max-height:51dvh;padding:12px;border:1px solid #8a9aae88;border-radius:12px}',
      '.tcp8 .row{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin:6px 0}.tcp8 p{margin:5px 0}',
      '.tcp8 .list{padding-top:6px;border-top:1px solid #8894ac44}.tcp8 [role=alert]{border-inline-start:3px solid #ed9c40;padding-inline:8px}',
      '.tcp8 pre{font:12px/1.6 monospace;margin:6px 0;padding:6px;white-space:pre-wrap;overflow-wrap:anywhere;background:#8794b014}',
      '.tcp8 .plus{background:#23b87625}.tcp8 .minus{background:#ef554b24}.tcp8 label{display:block;cursor:pointer}',
    ].join('');

    // Full context with a single changed range (common line prefix/suffix).
    function diff(a, b) {
      const lines = t => t === null ? [null] : t === '' ? [''] : t.match(/[^\n]*\n|[^\n]+$/g);
      const left = lines(a), right = lines(b);
      let start = 0, end = 0;
      if (a && b) {
        while (start < left.length && left[start] === right[start]) start++;
        while (end + start < Math.min(left.length, right.length) && left.at(-1 - end) === right.at(-1 - end)) end++;
      }
      const visible = t => t === null ? '（不存在）' : JSON.stringify(t).replace(/\uFEFF/g, '\\uFEFF');
      const block = (arr, prefix) => arr.map(t => prefix + ' ' + visible(t) + '\n').join('');
      return h('pre', { dir: 'ltr', 'aria-label': '記録した編集差分' },
        block(left.slice(0, start), ' '),
        h('span', { className: 'minus' }, block(left.slice(start, left.length - end), '−')),
        h('span', { className: 'plus' }, block(right.slice(start, right.length - end), '+')),
        end > 0 && block(right.slice(-end), ' '));
    }

    // Local display window only. The Host does not return an expiry time.
    function remaining(at, page) {
      if (!at || at.page !== page || document.visibilityState !== 'visible' || !Number.isFinite(at.tick)) return 0;
      const tick = window.performance?.now?.();
      return Number.isFinite(tick) && tick >= at.tick ? Math.max(0, 60000 - (tick - at.tick)) : 0;
    }

    function Panel({ session }) {
      const [view, show] = R.useState(null);
      const [review, inspect] = R.useState(null);
      const [name, edit] = R.useState('');
      const [busy, wait] = R.useState(false);
      const [error, warn] = R.useState('');
      const [result, report] = R.useState('');
      const [checked, mark] = R.useState(false);
      const [page, changePage] = R.useState(0);
      R.useEffect(() => {
        const invalidate = () => { changePage(n => n + 1); mark(false); };
        document.addEventListener('visibilitychange', invalidate);
        window.addEventListener('pagehide', invalidate);
        return () => {
          document.removeEventListener('visibilitychange', invalidate);
          window.removeEventListener('pagehide', invalidate);
        };
      }, []);
      R.useEffect(() => {
        if (!review?.at || review.conflict) return;
        const timer = setTimeout(() => inspect(prev => prev === review ? { ...prev, at: null } : prev),
          remaining(review.at, page));
        return () => clearTimeout(timer);
      }, [review, page]);
      const current = R.useRef(null);
      R.useEffect(() => () => current.current?.abort(), []);
      async function call(op, args = {}) {
        if (current.current) return;
        const controller = new AbortController();
        current.current = controller;
        wait(true); mark(false); warn(''); report(''); inspect(null);
        async function send(action, data) {
          const response = await fetch('/api/tobkiri-file-checkpoints', {
            method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
            signal: controller.signal,
            headers: { 'Content-Type': 'application/json', 'X-Tobkiri-Checkpoint': '1' },
            body: JSON.stringify({ session, op: action, scope: view?.scope, ...data }),
          });
          const value = await response.json();
          if (!response.ok || value.error) { warn(value.error || '操作が拒否されました。'); return; }
          return value;
        }
        try {
          const at = op === 'review' && document.visibilityState === 'visible'
            ? { page, tick: window.performance?.now?.() } : null;
          const value = await send(op, args);
          if (!value) return;
          if (op === 'review') inspect({ ...value, at });
          else if (op === 'list') show(value);
          else {
            report(value.message);
            const fresh = await send('list');
            if (fresh) show(fresh);
          }
        } catch {
          warn('結果が不明です。再実行せず、対象ファイルと記録を確認してください。');
        } finally { wait(false); current.current = null; }
      }
      const btn = (label, onClick, disabled = false, className) => h('button',
        { type: 'button', onClick, disabled: busy || disabled, className }, label);
      function confirmView() {
        const conflict = review.conflict || (!remaining(review.at, page) && '現在版は未確認です。もう一度差分を確認してください。');
        const verb = review.oldText === null ? '削除して作成前に戻す' :
          review.newText === null ? '削除前の内容で再作成' : '編集前の内容で上書き';
        return h('div', null,
          h('strong', null, review.name, ' のみ'),
          h('p', null, '− 編集前 / ＋ 編集後（各行を引用符で囲み、改行は \\n、CR は \\r と表示）'),
          diff(review.oldText, review.newText),
          h('p', null, '編集直後の版：', review.version),
          conflict ? h('p', { role: 'alert' }, conflict) :
            h('div', null,
              h('p', null, '比較時点の版と一致。確認欄は比較開始から最長60秒で閉じます。サーバーの有効期限を示すものではありません。処理中は他の編集を止めてください。'),
              review.newText === null && h('p', null, '内容のみ再作成します。以前の権限・日時は戻りません。'),
              h('label', null, h('input', { type: 'checkbox', checked, onChange: e => mark(e.target.checked) }),
                ' この1ファイルの差分と版を確認しました'),
              btn(verb, () => call('restore', { id: review.id, token: review.token, confirm: true }), !checked, 'danger')),
          btn('一覧に戻る', () => call('list')));
      }
      return h('section', { className: 'tcp8', 'aria-label': '編集前チェックポイント' },
        h('style', null, css),
        !view ? btn('編集前の記録', () => call('list')) :
          h('div', { className: 'panel' },
            h('div', { className: 'row' }, h('strong', null, '編集前の記録'),
              btn('更新', () => call('list')), btn('閉じる', () => { show(null); inspect(null); warn(''); report(''); })),
            h('p', null, '対象：', h('bdi', null, view.root), ' / この会話のみ'),
            review ? confirmView() : h('div', null,
              h('p', null, '通常のテキスト1件・32 KiBまで。指定したパスの次の write / edit / apply_patch が対象。秘密情報は指定しないでください。'),
              view.selected ? h('div', { className: 'row' }, '予約中：', view.selected, btn('予約取消', () => call('cancel'))) :
                h('div', { className: 'row' },
                  h('input', { type: 'text', maxLength: 180, value: name, placeholder: '例：docs/notes.md',
                    'aria-label': '対象の相対パス', onKeyDown: e => e.stopPropagation(), onChange: e => edit(e.target.value) }),
                  btn('次の1回を予約', () => call('arm', { name }), !name || view.items.length >= view.capacity, 'action')),
              h('p', null, '保管庫 ', view.items.length, ' / ', view.capacity,
                ' 件。7日後は閲覧・復元できません。自動削除なし。上限時は不要な記録を選んで破棄してください。'),
              view.notice && h('p', { role: 'alert' }, view.notice),
              ...view.items.map(item => h('div', { key: item.id, className: 'row list' },
                h('bdi', null, item.name || item.id.slice(-8)), new Date(item.time).toLocaleString(), states[item.state],
                item.state === 'ready' && btn('差分を確認', () => call('review', { id: item.id })),
                btn('記録を破棄', () => {
                  const selected = (item.name || item.id.slice(-8)) + '・' + new Date(item.time).toLocaleString();
                  if (window.confirm(selected + ' の保管記録だけを破棄します。元ファイルは変更しません。よろしいですか？')) {
                    call('discard', { id: item.id, confirm: true });
                  }
                }))))),
        result && h('p', { role: 'status' }, result), error && h('p', { role: 'alert' }, error));
    }

    return {
      inject: ['slots', 'remote', 'remoteAccess'],
      apply(ctx) {
        if (!ctx.remote.$host.isLoopback) return;
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock', id: 'tobkiri-file-checkpoints', order: 38,
          inject: id => ({ checkpointSession: id, hooks: { owner: ctx.remoteAccess.source('session', id, 'tobkiri-file-checkpoints') } }),
        }, ({ checkpointSession, useOwner }) => useOwner(value => value)
          ? h(Panel, { key: checkpointSession, session: checkpointSession }) : null));
      },
    };
  },
});
