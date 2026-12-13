window.__ModuleLoader__.load({
  id: 'dsh-tobkiri-preset-check',
  factory(require) {
    const R = require('react'), h = R.createElement;
    const name = 'tobkiri-preset-check';
    const labels = { name: '表示名', description: '説明', prefix: '指示', suffix: '補足',
      excluded: '除外 Skill', fileTools: '宣言されたファイルツール' };
    const tools = { read: 'read', readImage: 'read_image', write: 'write', edit: 'edit', applyPatch: 'apply_patch' };
    const css = [
      '.tp97{font:14px/1.6 system-ui,sans-serif;overflow-wrap:anywhere;max-width:780px;margin:auto;padding:12px 8px 32px}',
      '.tp97 *{box-sizing:border-box}.tp97 h2{font-size:21px;margin:0 0 4px}.tp97 h3{font-size:16px;margin:0 0 6px}',
      '.tp97 p{margin:6px 0}.tp97 small{opacity:.82}.tp97 .row{display:flex;gap:7px;flex-wrap:wrap;align-items:center}',
      '.tp97 .box{margin:12px 0;padding:12px;border-radius:12px;border:1px solid #8996b457}',
      '.tp97 :is(button,input,select,textarea){color:inherit;font:inherit;border:1px solid #8894ad88;border-radius:8px;min-width:0;max-width:100%;padding:6px 9px}',
      '.tp97 :is(input,textarea){background:transparent}.tp97 input[type=text],.tp97 textarea{width:100%;display:block;resize:vertical}',
      '.tp97 select option{background:Canvas;color:CanvasText}.tp97 button{cursor:pointer}.tp97 :disabled{opacity:.63;cursor:default}',
      '.tp97 button.primary{background:#3057bd;color:white}.tp97 button:enabled:hover{box-shadow:0 0 0 2px #517ae76b}',
      '.tp97 :focus-visible{outline:2px solid #6484dc}.tp97 label{display:block;margin:6px 0}',
      '.tp97 [role=alert]{border-inline-start:3px solid #e79032;padding:4px 12px}.tp97 [role=status]{color:inherit}',
      '.tp97 .diff{display:grid;gap:5px;grid-template-columns:repeat(auto-fit,minmax(min(180px,100%),1fr));margin:3px 0 12px}',
      '.tp97 pre{white-space:pre-wrap;font:inherit;overflow-wrap:anywhere;padding:7px;margin:0;border-radius:6px;background:#8398ba1c}',
      '.tp97 .after{background:#149c9322}.tp97 code{font-size:12px}',
    ].join('');

    const fresh = base => ({
      name: base.name, description: base.description, prefix: base.prefix, suffix: base.suffix,
      extra: '', disable: [], skill: '', fileTool: '',
    });
    const same = (a, b) => !!a && !!b && a.rowId === b.rowId && a.presetId === b.presetId &&
      typeof a.version === 'string' && a.version === b.version;
    function data({ source, edit }) {
      const { extra, skill, fileTool, ...values } = edit;
      return { origin: source.origin, draft: { ...values,
        exclude: extra.split('\n').map(v => v.trim()).filter(Boolean) }, probe: { skill, fileTool } };
    }
    function download(report) {
      const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2) + '\n'], { type: 'application/json' }));
      try {
        const a = document.createElement('a');
        a.href = url;
        a.download = 'preset-review-' + report.origin.presetId + '-' + report.receipt.slice(0, 10) + '.json';
        a.click();
      } finally { setTimeout(() => URL.revokeObjectURL(url), 30000); }
    }
    function differences({ changes, test }) {
      function format(value) {
        if (Array.isArray(value)) return value.join(', ') || '（なし）';
        return JSON.stringify(value);
      }
      return h('div', { className: 'box', 'aria-label': '試験結果' },
        h('h3', null, '静的検証 OK ・ 未適用'),
        test.skillExcluded !== null && h('p', null, 'Skill：', test.skillExcluded ? '除外対象' : '除外リスト外（存在・利用可否は未確認）'),
        test.toolDeclared !== null && h('p', null, 'ファイルツール：', test.toolDeclared ? '定義上は有効（実行権限は未確認）' : '定義上は無効'),
        changes.length ? h('p', null, '変更 ', changes.length, ' 項目') : h('p', null, '差分はありません。'),
        ...changes.map(change => h('div', { key: change.field },
          h('strong', null, labels[change.field]),
          h('div', { className: 'diff' },
            h('pre', { dir: 'auto' }, '元：', format(change.before)),
            h('pre', { className: 'after', dir: 'auto' }, '案：', format(change.after))))));
    }

    function Page({ cache }) {
      const [form, update] = R.useState(cache.current);
      const [rows, show] = R.useState(null);
      const [pick, select] = R.useState('');
      const [busy, wait] = R.useState(false);
      const [result, report] = R.useState(null);
      const [problem, warn] = R.useState('');
      const [message, tell] = R.useState('');
      const active = R.useRef(null);
      const revision = R.useRef(0);
      const rendered = revision.current;
      const selected = rows?.find(row => row.rowId === pick);
      const bound = same(selected, form?.source.origin);
      const base = form?.source.base, edit = form?.edit;
      const dirty = form && JSON.stringify(edit) !== JSON.stringify(fresh(base));
      function invalidate() {
        ++revision.current;
        active.current?.abort(); active.current = null;
        wait(false); report(null); warn(''); tell('');
      }
      function replace(value) {
        invalidate();
        cache.current = value;
        update(value);
      }
      async function act(op) {
        if (active.current || (op !== 'list' && rendered !== revision.current)) return;
        if ((op === 'test' || op === 'export') && !bound) return;
        if (op === 'load' && !selected) return;
        if (op === 'load' && dirty && !window.confirm('手元の下書きを破棄して選択した元版を読み込みますか？')) return;
        const started = ++revision.current;
        const controller = new AbortController();
        const live = () => !controller.signal.aborted && active.current === controller && started === revision.current;
        active.current = controller; wait(true); warn(''); tell('');
        if (op === 'list') { show(null); select(''); }
        if (op !== 'export') report(null);
        try {
          const args = op === 'list' ? {} : op === 'load' ? { origin: selected } : data(form);
          if (op === 'export') args.receipt = result.receipt;
          const response = await fetch('/api/tobkiri-preset-check', {
            method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
            headers: { 'Content-Type': 'application/json', 'X-Tobkiri-Preset-Check': '1' },
            body: JSON.stringify({ op, ...args }), signal: controller.signal,
          });
          const value = await response.json();
          if (!live()) return;
          if (!response.ok || value.error) { warn(value.error || '操作が拒否されました。'); report(null); return; }
          if (op === 'list') {
            show(value.rows);
            select(value.rows.find(row => same(row, form?.source.origin))?.rowId ?? '');
          }
          if (op === 'load') {
            if (!same(value.origin, selected)) throw Error();
            replace({ source: value, edit: fresh(value.base) });
          }
          if (op === 'test') report(value);
          if (op === 'export') {
            if (!same(value.report?.origin, selected) || value.report.receipt !== result.receipt ||
              value.report.applied !== false) throw Error();
            download(value.report);
            tell('ダウンロードを要求しました。設定は変更していません。');
          }
        } catch {
          if (live()) { report(null); warn('照合または書き出しに失敗しました。下書きと元定義は変更していません。'); }
        } finally {
          if (active.current === controller) { wait(false); active.current = null; }
        }
      }
      R.useEffect(() => {
        void act('list');
        return () => { ++revision.current; active.current?.abort(); active.current = null; };
      }, []);

      const btn = (title, fn, off = false, primary = false) =>
        h('button', { type: 'button', onClick: fn, disabled: off || busy, className: primary ? 'primary' : undefined }, title);
      const set = (key, value) => replace({ ...form, edit: { ...edit, [key]: value } });
      const field = (key, title, lines = 0) => h('label', null, title,
        h(lines ? 'textarea' : 'input', {
          ...lines ? { rows: lines } : { type: 'text' },
          'aria-label': title, value: edit[key], disabled: busy, spellCheck: false, autoComplete: 'off',
          onChange: e => set(key, e.target.value),
        }));
      return h('section', { className: 'tp97', 'aria-label': 'ローカルプリセット検証' },
        h('style', null, css), h('h2', null, 'プリセットの検証'),
        h('p', null, '登録済みのローカル定義を元に、変更案を試します。保存・有効化は行いません。'),
        h('div', { className: 'box' },
          h('div', { className: 'row' },
            h('select', { 'aria-label': 'プロファイルの定義', value: pick, disabled: !rows?.length,
              onChange: e => { invalidate(); select(e.target.value); } },
            h('option', { value: '' }, 'ローカル定義を選択'),
            ...(rows ?? []).map(row => h('option', { key: row.rowId, value: row.rowId }, row.presetId + ' / ' + row.rowId))),
            btn('読み込む', () => act('load'), !pick), btn('一覧更新', () => act('list'))),
          rows?.length === 0 && h('p', null, '対象がありません。プロファイルに直接追加した有効な定義のみが対象です。'),
          h('small', null, '標準・共有・上書き行は対象外です。条件式、外部プラグインなどは読み込めません。')),
        form && h('div', null,
          h('div', { className: 'box' },
            h('h3', null, '編集中：', form.source.origin.presetId),
            rows && !bound && h('p', { role: 'alert' },
              '一覧の選択と編集中の版が一致しません。下書きは保持しています。元の定義を選び直すか、別の版を読み込んでください。'),
            h('small', null, 'プロファイル直接追加 / ', form.source.origin.rowId, ' / 版 ', h('code', null, form.source.origin.version.slice(0, 16))),
            field('name', labels.name), field('description', labels.description, 2),
            base.prefix === null ? h('p', null, '指示：Persona 行なし') :
              h(R.Fragment, null, field('prefix', labels.prefix, 4), field('suffix', labels.suffix, 2)),
            h('small', null, '機密情報は入力しないでください。草稿はこの画面のメモリ内のみで、ページ再読込時に失われます。')),
          h('div', { className: 'box' },
            h('h3', null, 'Skill とツールの範囲'),
            h('p', null, 'モデル：実行時の選択を継承。ここでは変更しません。'),
            base.excluded === null ? h('p', null, 'Skill：宣言なし') : h(R.Fragment, null,
              h('p', null, '既存の除外：', base.excluded.join(', ') || 'なし'),
              field('extra', '追加で除外する Skill（1行1件）', 2)),
            h('p', null, 'ファイルツール：元の定義で有効なものだけを無効にできます。'),
            base.fileTools === null ? h('small', null, 'ファイルツールの宣言なし') :
              h('div', { className: 'row' }, ...Object.entries(tools).map(([key, label]) =>
                base.fileTools.includes(key) ? h('label', { key }, h('input', {
                  type: 'checkbox', checked: edit.disable.includes(key), disabled: busy,
                  onChange: e => set('disable', e.target.checked ? [...edit.disable, key] : edit.disable.filter(k => k !== key)),
                }), ' ', label, ' を無効化') : h('small', { key }, label + '：無効')))),
          h('div', { className: 'box' },
            h('h3', null, 'ローカル試験'),
            h('p', null, '対象は表示中の定義・変更案と下の任意の名前だけ。会話本文・実ファイルは使いません。モデル呼出し、ツール実行、権限追加はありません。'),
            base.excluded !== null && field('skill', '確認する Skill 名'),
            base.fileTools !== null && h('label', null, '確認するファイルツール ',
              h('select', { 'aria-label': '確認するファイルツール', value: edit.fileTool, disabled: busy, onChange: e => set('fileTool', e.target.value) },
                h('option', { value: '' }, '指定なし'),
                ...Object.entries(tools).map(([key, label]) => h('option', { key, value: key }, label)))),
            h('div', { className: 'row' },
              btn('変更案を検証', () => act('test'), !bound, true),
              btn('草稿を破棄', () => {
                if (!dirty || window.confirm('この草稿を破棄しますか？')) replace(null);
              })))),
        busy && h('p', { role: 'status' }, '照合中…'),
        problem && h('p', { role: 'alert' }, problem),
        bound && result && h('div', null, differences(result),
          result.changes.length > 0 && h('div', null, h('p', null, '元と案の差分を含みます。登録用の設定ファイルではありません。'),
            btn('差分 JSON を書き出す', () => act('export'), false, true))),
        message && h('p', { role: 'status' }, message));
    }

    return {
      inject: ['slots', 'remoteAccess', 'remote'],
      apply(ctx) {
        if (!ctx.remote.$host.isLoopback) return;
        ctx.remoteAccess.whenAccess('agentPresets/read', () => {
          const cache = { current: null };
          return ctx.slots.inject('settings.section', () => ctx.slots.register({
            name: 'settings.section', id: name, order: 21, label: () => 'プリセット検証',
          }, () => h(Page, { cache })));
        });
      },
    };
  },
});
