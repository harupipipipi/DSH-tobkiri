window.__ModuleLoader__.load({
  id: 'tobkiri-config-history',
  factory(require) {
    const { createElement: h, useState, useRef } = require('react');
    const areas = new Map([['palette', '配色'], ['typography', '文字サイズ']]);
    const outcomes = new Map([
      ['committed', '確定'], ['unchanged', '変更なし'], ['rejected', '拒否'],
      ['conflict', '拒否（競合）'], ['unknown', '結果未確認'],
    ]);
    const choices = [
      ['light', '配色：ライト'], ['dark', '配色：ダーク'], ['system', '配色：システムに合わせる'],
      ['reading', '文字を大きく：本文18 / コード15 / 端末16 px'],
      ['standard', '標準サイズ：本文14 / コード11 / 端末13 px'],
    ];
    const isRevision = n => Number.isSafeInteger(n) && n >= 0;
    const uncertain = '結果を確認できません。再適用する前に現在の設定と履歴を確認してください。';

    async function request(input) {
      const result = await fetch('/tobkiri/config-history', {
        method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
        signal: AbortSignal.timeout(15000),
      });
      if (!result.ok) throw Error('unavailable');
      return result.json();
    }

    function Panel({ revisionAtSelection }) {
      const [entries, setEntries] = useState(null);
      const [limit, setLimit] = useState(0);
      const [count, setCount] = useState(10);
      const [choice, setChoice] = useState(null);
      const [notice, setNotice] = useState('');
      const [pending, setPending] = useState(false);
      const lock = useRef(false);

      function choose(event) {
        const action = event.target.value;
        if (!action) { setChoice(null); return; }
        const revision = revisionAtSelection();
        setChoice(isRevision(revision) ? { action, revision } : null);
        setNotice(isRevision(revision) ? '' : '現在の版を取得できないため、変更できません。');
      }

      // Opening the Settings panel, viewing history and selecting a preset do
      // not write settings. Only the dedicated apply button passes a change.
      async function refresh(change) {
        if (lock.current) return;
        lock.current = true;
        setPending(true);
        setChoice(null);
        setNotice('');
        if (change) {
          try {
            const { event, recorded } = await request(change);
            let status = outcomes.get(event.outcome);
            if (!status || event.outcome === 'unknown') status = uncertain;
            if (event.outcome === 'conflict') status += '。最新の設定を確認し、選び直してください。';
            if (!recorded) status += '。履歴の保存に失敗しました。';
            setNotice(status);
          } catch {
            setNotice(uncertain);
          }
        }
        try {
          const data = await request({ action: 'list' });
          if (!Array.isArray(data.entries) || data.limit !== 50) throw Error('invalid history');
          setEntries(data.entries.slice(0, data.limit));
          setLimit(data.limit);
          setCount(10);
        } catch {
          setEntries(null);
          setLimit(-1);
        } finally {
          setPending(false);
          lock.current = false;
        }
      }

      const button = (label, onClick, disabled = false) => h('button', {
        type: 'button', onClick, disabled: pending || disabled,
        style: { padding: '5px 10px', font: 'inherit', border: '1px solid #8886', borderRadius: 8 },
      }, label);
      const line = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 };
      return h('details', { style: { padding: '12px 0', width: '100%' } },
        h('summary', { style: { cursor: 'pointer' } }, '表示プリセットの変更履歴'),
        h('p', null, 'この欄で適用した変更のみ。ほかの設定操作は記録しません。履歴には値を含めず、プロファイルごとに最新50件を保持します。'),
        h('div', { style: line },
          button(limit === 0 ? '履歴を表示' : '履歴を更新', () => refresh(null)),
          h('span', { role: 'status' }, pending ? '処理中…' : limit === 0 ? '未取得' : limit < 0
            ? '履歴を取得できませんでした' : entries.length === 0 ? '履歴はありません' : entries.length + '件')),
        notice && h('p', { role: 'status' }, notice),
        entries !== null && h('p', null, '適用すると実際の表示設定が変わります。DSH で共有中の設定はほかのプロファイルにも反映されます。'),
        entries !== null && h('div', { style: { ...line, marginTop: 12 } },
          h('select', { 'aria-label': '変更する表示設定', value: choice?.action || '', onChange: choose,
            disabled: pending, style: { maxWidth: '100%', padding: 6, font: 'inherit' } },
          h('option', { value: '' }, 'プリセットを選択'),
          ...choices.map(([key, label]) => h('option', { key, value: key }, label))),
          button('選択した変更を適用して記録', () => refresh(choice), !choice)),
        entries?.length > 0 && h('ol', { 'aria-label': '変更履歴', style: { listStyle: 'none', padding: 0 } },
          ...entries.slice(0, count).map(({ time, area, outcome, revision }, index) =>
            h('li', { key: index, style: { ...line, borderBottom: '1px solid #8884', padding: '8px 0' } },
              h('time', null, new Date(time).toLocaleString('ja-JP')),
              h('strong', null, areas.get(area)), h('span', null, outcomes.get(outcome)),
              h('span', null, isRevision(revision) ? '版 ' + revision : '版未確認')))),
        entries?.length > count && button('さらに表示', () => setCount(count + 10)));
    }

    function apply(ctx) {
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) return;
      ctx.inject(['slots', 'configForms'], scope => {
        const name = 'settings.general.group.data.item';
        scope.effect(() => scope.slots.inject(name, () => scope.slots.register({
          name, id: 'tobkiri-config-history', order: 90,
          inject: () => ({
            revisionAtSelection() {
              const form = scope.configForms.get('ui-theme').getSnapshot();
              return form.status === 'ready' && form.writable ? form.revision : undefined;
            },
          }),
        }, Panel)), 'tobkiri-config-history.panel');
      });
    }
    return { inject: [], apply };
  },
});
