window.__ModuleLoader__.load({
  id: 'tobkiri-store-custody',
  factory(require) {
    const { createElement: h, useRef, useState } = require('react');
    const label = { cards: 'カード', grid: '表', order: '並び順', limit: '表示件数', unused: '未使用',
      stored: '保存済み', erased: '削除済み', newest: '新しい順', oldest: '古い順', register: '専用ストアを登録',
      private: '非公開', paired: '共有', readonly: '読取専用', allow: '初回の書込許可と保存',
      write: '保存', handoff: '引き渡し', erase: '設定を削除', reset: '再登録' };
    const name = id => label[id] ?? (id ? id + '件' : 'なし');
    const other = actor => actor === 'cards' ? 'grid' : 'cards';
    const date = time => new Date(time).toLocaleString('ja-JP');
    const sameIntent = (a, b) => ['slot', 'action', 'from', 'to', 'writer'].every(k => a[k] === b[k]);
    const recorded = (view, receipt) => view.receipts.some(r => r.id === receipt.id
      && r.rev === receipt.rev && r.at === receipt.at && sameIntent(r, receipt));
    const style = '.tc22{margin:auto;box-sizing:border-box;padding:22px;width:min(660px,94vw);max-height:88dvh;overflow:auto;'
      + 'border:1px solid #8794a04d;border-radius:18px;background:var(--dsw-alias-bg-layer-2,Canvas);'
      + 'color:var(--dsw-alias-label-primary,CanvasText);font:14px/1.55 system-ui;text-align:left;white-space:normal;overflow-wrap:anywhere}'
      + '.tc22::backdrop{background:#16243866}.tc22 summary{cursor:pointer}.tc22 header,.tc22 footer{display:flex;flex-wrap:wrap;align-items:center;gap:8px;justify-content:space-between}'
      + '.tc22 h2{font-size:19px;margin:0}.tc22 p{margin:8px 0}.tc22 small{font-size:12px;display:block}.tc22 code{white-space:normal;user-select:text}'
      + '.tc22 section{border-radius:12px;background:#7991a514;padding:12px;margin:12px 0}.tc22-open,.tc22 button,.tc22 select,.tc22 input{'
      + 'font:inherit;color:inherit;background:none;border:1px solid #8293a169;padding:6px 10px;border-radius:8px;cursor:pointer;max-width:100%;margin:3px 5px 3px 0}'
      + '.tc22 input{width:21em;cursor:text}.tc22 select{appearance:auto;background:Canvas;color:CanvasText}.tc22-open{border:none;display:flex;gap:6px;align-items:center}'
      + '.tc22 button:hover,.tc22-open:hover,.tc22 [aria-pressed=true]{background:#7e9ab534}.tc22 button:disabled{opacity:.55;cursor:default}'
      + '.tc22 .confirm{background:#1858af;color:white}.tc22 table{width:100%;border-collapse:collapse}.tc22 td{padding:6px 6px 6px 0;border-bottom:1px solid #8499af35}'
      + '.tc22 [role=status]{font-weight:600;margin:10px 0}.tc22 .warn{background:#d997151f}';

    async function send(body, actor = 'owner') {
      const response = await fetch('/tobkiri/store-custody/' + actor, {
        method: 'POST', mode: 'same-origin', redirect: 'error', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(7000),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error ?? 'unavailable');
      return data;
    }

    function history(view, role, settings) {
      const rows = [...view.receipts];
      if (settings.order?.value === 'oldest') rows.reverse();
      const list = rows.slice(0, settings.limit?.value ?? 5);
      const item = r => (r.slot ? name(r.slot) + '・' : '') + name(r.action)
        + (r.writer ? '（' + name(r.writer) + '）' : r.from !== r.to ? ' ' + name(r.from) + ' → ' + name(r.to) : '');
      return h('details', { open: true },
        h('summary', null, 'このプロファイルの操作票（最新64件から ', list.length, '件）'),
        role === 'grid' ? h('table', null, h('tbody', null, list.map(r => h('tr', { key: r.id },
          h('td', null, '#' + r.rev), h('td', null, date(r.at)), h('td', null, item(r), h('small', null, h('code', null, r.id)))))))
          : list.map(r => h('section', { key: r.id }, h('strong', null, '#' + r.rev + ' ' + item(r)),
            h('small', null, date(r.at)), h('code', null, r.id))));
    }

    function Manager({ wide }) {
      const dialog = useRef(null), lock = useRef(false), lookup = useRef(null);
      const [current, set] = useState(null), [preview, show] = useState(null);
      const [busy, wait] = useState(false), [message, tell] = useState('');
      const { view, role, settings } = current ?? {};
      async function load(prefer, profile, receipt) {
        const data = await send({ op: 'status' });
        if ((profile && data.profile !== profile) || (receipt && !recorded(data, receipt))) throw Error('stale');
        const active = data.active.includes(prefer) ? prefer : data.active[0];
        const visible = active && data.rev ? await send({ op: 'view', stamp: data.stamp }, active) : { settings: {} };
        set({ view: data, role: active, settings: visible.settings });
      }
      async function run(fn, approving = false) {
        if (lock.current) return;
        lock.current = true;
        wait(true);
        tell('');
        try { await fn(); }
        catch (error) {
          const known = { stale: '表示が古くなりました。再読込してやり直してください。',
            'receipt-changed': '表示中の記録と照合結果が異なります。元のプロファイルを再読込し、同じ操作 ID で照合してください。',
            missing: '保存記録が不足しています。未使用として書き込めません。',
            expired: '確認の期限が切れたか、すでに使用済みです。操作票を確認してください。',
            denied: 'この環境では操作できません。', incompatible: '登録が重複しているか、形式や版が違います。' };
          tell(approving
            ? '結果を確認できません。再実行せず、プロファイル ' + view.profile + ' で操作 ID を照合してください。' + preview.id
              + (error.message === 'unknown' ? ' ホスト再起動後に確認してください。' : '')
            : known[error.message] ?? '記録を確認できません。書き込まず、ホスト再起動後に確認してください。');
          set(null);
          show(null);
        } finally { lock.current = false; wait(false); }
      }
      const prepare = (slot, action, value) => run(async () => {
        const p = await send({ op: 'prepare', stamp: view.stamp, slot, action, value }, value == null ? 'owner' : role);
        show(p);
        dialog.current.scrollTop = 0;
      });
      const finish = approve => run(async () => {
        const result = await send({ op: approve ? 'approve' : 'cancel', id: preview.id });
        const receipt = result.receipt;
        if (approve ? receipt?.id !== preview.id || receipt.rev !== view.rev + 1
          || !Number.isSafeInteger(receipt.at) || receipt.at <= 0 || !sameIntent(receipt, preview.intent)
          : result.cancelled !== true) throw Error();
        const outcome = approve ? '保存しました。プロファイル：' + view.profile + ' / 版 ' + receipt.rev
          + ' / 操作 ID：' + preview.id : '取り消しました。';
        show(null);
        // The acknowledgement already settled the operation. A later failed
        // refresh (or a different profile at this origin) cannot undo it.
        try {
          await load(role, view.profile, receipt);
          tell(outcome);
        } catch {
          set(null);
          tell(outcome + ' 最新の表示は未確認です。同じプロファイルを再読込してください。');
        }
      }, approve);
      const button = (text, click, props) => h('button', { type: 'button', disabled: busy, onClick: click, ...props }, text);
      function editor(slot) {
        const row = view.stores[slot], owner = row.owner, active = view.active.includes(owner);
        const peer = other(owner), visible = settings[slot], noun = name(slot);
        const options = slot === 'order' ? ['newest', 'oldest'] : [5, 10, 20];
        return h('section', { key: slot },
          h('header', null, h('strong', null, noun + ' ・ ' + name(row.phase)),
            h('span', null, name(owner) + (active || !owner ? '' : '（登録なし）') + ' / ' + (row.mode === 'readonly' ? '相手は読取専用' : name(row.mode)))),
          visible && h('label', null, name(role) + ' での設定 ',
            h('select', { 'aria-label': noun, disabled: busy || !visible.writable,
              value: visible.value ?? '', onChange: e => prepare(slot, 'write',
                slot === 'order' ? e.target.value : Number(e.target.value)) },
              h('option', { value: '', disabled: true }, '未設定'),
              options.map(value => h('option', { key: value, value }, name(value))))),
          active && !visible && h('p', null, 'この表示からは読み書きできません。'),
          !!row.allowed && h('small', null, name(row.allowed) + ' に書込許可あり（この起動中の登録に限定）'),
          h('div', null, active ? ['private', 'paired', 'readonly'].map(mode =>
            mode !== row.mode && (mode === 'private' || view.active.includes(peer))
              && button(name(mode) + 'に変更', () => prepare(slot, mode), { key: mode, 'aria-label': noun + 'を' + name(mode) + 'に変更' }))
            : owner ? h('div', null,
              h('p', null, '元の表示は登録されていません。アンインストール済みとは限りません。'),
              view.active.includes(peer) && button(noun + 'を' + name(peer) + 'へ引き渡す', () => prepare(slot, 'handoff')),
              button(noun + 'の設定を削除', () => prepare(slot, 'erase')))
              : view.active.length === 1 && button(noun + 'を再登録', () => prepare(slot, 'reset'))));
      }
      function confirmation({ id, expires, intent: i, value }) {
        return h('section', { className: 'warn' },
          h('strong', null, name(i.action), i.slot && ' ・ ' + name(i.slot)),
          h('p', null, i.from !== i.to ? '所有者：' + name(i.from) + ' → ' + name(i.to)
            : '所有者：' + name(i.from) + ' / 相手：' + name(other(i.from))),
          i.writer && h('p', null, '書き込み元：' + name(i.writer) + ' / 新しい設定：' + name(value)),
          i.action === 'readonly' && h('p', null, '相手は読み取りのみ。以前の書込許可は取り消されます。'),
          i.action === 'paired' && h('p', null, '相手に読み取りを許可します。書き込みは初回承認後に限ります。'),
          i.action === 'allow' && h('p', null, 'この書き込み元と設定にだけ、今回の登録中は書き込みを許可します。'),
          i.action === 'handoff' && h('p', null, '値を移動せず所有者だけを変更し、非公開に戻します。'),
          i.action === 'erase' && h('p', null, 'この設定は復元できません。値を含まない操作票は残ります。'),
          i.action === 'register' && h('p', null, '並び順・表示件数を未使用、非公開として登録します。'),
          h('small', null, '期限：' + date(expires) + ' / 操作 ID：', h('code', null, id)),
          h('footer', null, button('取消', () => finish(false)), button('承認して確定', () => finish(true), { className: 'confirm' })));
      }
      return h('div', null, h('style', null, style),
        button(h('span', null, '▤', wide && ' 表示データ'), () => {
          dialog.current.showModal();
          set(null);
          run(load);
        }, { className: 'tc22-open', 'aria-label': '表示データの管理', title: '表示データの管理' }),
        h('dialog', { className: 'tc22', ref: dialog, 'aria-label': '表示データの管理',
          onCancel: e => { if (busy || preview) e.preventDefault(); if (preview && !busy) finish(false); } },
          h('header', null, h('h2', null, '表示データの管理'), !preview && button('閉じる', () => dialog.current.close())),
          h('p', null, 'この拡張の操作票の表示設定だけを管理します。他の拡張の保存内容は対象外です。'),
          view && h('small', null, 'プロファイル：', h('strong', null, view.profile), ' / 表示拡張 0.1.0 / ' + view.format + ' / 記録 ' + view.rev),
          h('div', { role: 'status' }, message || (busy && '確認中…')),
          preview ? confirmation(preview) : h('div', null,
            button('再読込', () => run(() => load(role))),
            view && (!view.rev ? h('section', null, h('p', null,
              '登録を確認できません。初回と記録一式の消失は区別できません。初回だけ登録してください。'),
            view.active.includes('cards') && button('専用ストアを登録', () => prepare(null, 'register')))
              : h('div', null, view.active.map(id => button(name(id), () => run(() => load(id)),
                { key: id, 'aria-pressed': role === id })),
                !role && h('p', null, '有効な表示の登録はありません。'),
                ['order', 'limit'].map(editor), history(view, role, settings))),
            h('details', null, h('summary', null, '操作 ID で照合'),
              h('input', { ref: lookup, 'aria-label': '操作 ID', maxLength: 36, autoComplete: 'off' }),
              button('照合する', () => run(async () => {
                const id = lookup.current.value;
                if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) return tell('操作 ID を確認してください。');
                const source = view ?? await send({ op: 'status' });
                const { receipt } = await send({ op: 'lookup', id });
                if (receipt === null ? source.receipts.some(r => r.id === id)
                  : receipt?.id !== id || !recorded(source, receipt)) throw Error('receipt-changed');
                tell((receipt ? '保存確認済み：' + name(receipt.action) + ' / 版 ' + receipt.rev + ' / ' + id
                  : '操作票が見つかりません。結果は未確定です。') + ' / プロファイル：' + source.profile);
              }))))));
    }
    function apply(ctx) {
      if (!['127.0.0.1', '[::1]'].includes(location.hostname)) return;
      ctx.inject(['slots'], scope => scope.slots.inject('sidebar.footer.action', () =>
        scope.slots.register({ name: 'sidebar.footer.action', id: 'tobkiri-store-custody' }, Manager)));
    }
    return { inject: [], apply };
  },
});
