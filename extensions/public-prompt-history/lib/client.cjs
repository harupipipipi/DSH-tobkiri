(() => {
  const pkg = 'dsh-tobkiri-public-prompt-history', namespace = 'tobkiriPublicPromptHistory';
  const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v)
    && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
  const session = s => typeof s === 'string' && s.length <= 256 && !!s.trim()
    && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s);
  const hash = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
  const scope = v => v === null || (exact(v, ['profile', 'key']) && hash(v.key)
    && typeof v.profile === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(v.profile));
  function codec(name, check) {
    return { mode: 'strict', typeSymbol: pkg + '#' + name, create: () => ({ parse(value) {
      if (!check(value)) throw Error('Invalid scope ' + name);
      return value;
    } }) };
  }
  const wire = { package: pkg, descriptors: [{
    id: pkg + '#' + namespace + '/scope', namespace, method: 'scope', service: namespace,
    invocation: { kind: 'direct' }, result: codec('result', scope),
    parameters: [{ source: 'json', name: 'sessionId', wire: 'sessionId', codec: codec('sessionId', session) }],
  }] };

  // The editor owns exactly two plain-text fields. No source lookup,
  // interpolation, Markdown rendering, clipboard read, command or send.
  const blank = { task: '', format: '' };
  const limit = 96;
  const plain = (s, max) => typeof s === 'string' && s.length <= max && s.isWellFormed()
    && s.split('\n').length <= 180
    && !/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s);
  const body = b => exact(b, ['task', 'format']) && plain(b.task, 8000) && plain(b.format, 2000);
  const saveable = b => body(b) && !!b.task.trim();
  const same = (a, b) => a.task === b.task && a.format === b.format;
  const compose = b => b.format === '' ? b.task : b.task + '\n\n' + b.format;
  function diff(left, right) {
    if (!plain(left, 8000) || !plain(right, 8000)) throw Error('Invalid text');
    const lines = s => s === '' ? [] : s.split('\n');
    const a = lines(left), b = lines(right);
    const lcs = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
      }
    }
    const rows = [];
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) { rows.push([' ', a[i++]]); j++; }
      else if (i < a.length && (j === b.length || lcs[i + 1][j] >= lcs[i][j + 1])) rows.push(['-', a[i++]]);
      else rows.push(['+', b[j++]]);
    }
    return rows;
  }

  // List metadata separately: selecting one version never reads another body.
  const id = s => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s);
  const validList = rows => Array.isArray(rows) && rows.length <= limit && Object.keys(rows).length === rows.length
    && Array.from(rows).every((r, i) => exact(r, ['id', 'digest', 'time', 'from']) && id(r.id) && hash(r.digest)
      && Number.isSafeInteger(r.time) && r.time > 0 && r.time < 8640000000000000
      && (r.from === null || (Number.isSafeInteger(r.from) && r.from > 0 && r.from <= i)))
    && new Set(rows.map(r => r.id)).size === rows.length;
  function check(ok) { if (!ok) throw Error('Conflict or unavailable'); }
  async function digest(key, rowId, b) {
    const data = new TextEncoder().encode(JSON.stringify([key, rowId, b.task, b.format]));
    const value = await crypto.subtle.digest('SHA-256', data);
    return [...new Uint8Array(value)].map(n => n.toString(16).padStart(2, '0')).join('');
  }
  function precondition(current, op) {
    check(validList(current) && validList(op.expected));
    check(JSON.stringify(current) === JSON.stringify(op.expected));
    if (op.kind === 'save') {
      check(current.length < limit && saveable(op.draft));
      if (current.length === 0) { check(op.pick === null && op.view === null); return; }
      check(op.pick === current.length && !same(op.draft, op.view));
    }
    check(['save', 'restore', 'preview'].includes(op.kind)
      && Number.isInteger(op.pick) && op.pick >= 1 && op.pick <= current.length);
    if (op.kind !== 'preview') check(saveable(op.view));
  }

  function openDb() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open(pkg, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('entries');
      r.onerror = () => reject(Error('Storage unavailable'));
      r.onsuccess = () => resolve(r.result);
    });
  }
  // All preconditions are checked again at the transaction slot. Do not await
  // crypto inside IndexedDB callbacks: that can auto-close a live transaction.
  async function transact(key, op, active) {
    check(hash(key) && active());
    let next;
    if (op.kind === 'save') {
      const rowId = crypto.randomUUID().replaceAll('-', '');
      next = { id: rowId, digest: await digest(key, rowId, op.draft), time: Date.now(), from: op.from };
    }
    if (op.kind !== 'list') precondition(op.expected, op);
    if (op.kind === 'save' && op.from !== null) {
      const original = op.expected[op.from - 1];
      check(original && original.digest === await digest(key, original.id, op.draft));
    }
    if (op.view !== null && ['save', 'restore'].includes(op.kind)) {
      const selected = op.expected[op.pick - 1];
      check(selected.digest === await digest(key, selected.id, op.view));
    }
    check(active());
    const db = await openDb();
    try {
      check(active());
      const value = await new Promise((resolve, reject) => {
        const tx = db.transaction('entries', ['save', 'restore'].includes(op.kind) ? 'readwrite' : 'readonly');
        const table = tx.objectStore('entries');
        let result;
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(Error('Storage changed'));
        function get(k, fn) {
          const request = table.get(k);
          request.onsuccess = () => {
            try { check(active()); fn(request.result); } catch { tx.abort(); }
          };
        }
        get(key, rows => {
          const all = rows === undefined ? [] : rows;
          check(validList(all));
          if (op.kind === 'list') { result = all; return; }
          precondition(all, op);
          function finish(selected) {
            if (op.kind !== 'save') { result = selected; return; }
            result = [...all, next];
            check(validList(result));
            table.add(op.draft, [key, next.id]);
            table.put(result, key);
          }
          if (!all.length) { finish(null); return; }
          get([key, all[op.pick - 1].id], selected => {
            check(saveable(selected) && (op.kind === 'preview' || same(selected, op.view)));
            finish(selected);
          });
        });
      });
      if (op.kind === 'preview') {
        const row = op.expected[op.pick - 1];
        check(row.digest === await digest(key, row.id, value));
      }
      check(active());
      return value;
    } finally { db.close(); }
  }

  if (typeof window === 'undefined') {
    module.exports = { wire, session, scope, body, saveable, compose, diff, digest, validList, precondition };
    return;
  }

  window.__ModuleLoader__.load({
    id: pkg,
    factory(require) {
      const React = require('react'), h = React.createElement;
      const title = '公開用プロンプトの版比較';
      const initial = { draft: blank, rows: [], from: null, pick: null, view: null };
      const css = [
        '.tk-ph{box-sizing:border-box;height:100%;overflow:auto;overflow-wrap:anywhere;padding:16px;font:14px/1.55 system-ui}',
        '.tk-ph :is(h2,h3){margin:10px 0;font-weight:650;font-size:15px}.tk-ph h2{font-size:17px}',
        '.tk-ph small{display:block;font-size:12px}.tk-ph article{border-top:1px solid GrayText;margin:14px 0}',
        '.tk-ph label{display:block;margin-top:12px}.tk-ph input{margin-right:5px}',
        '.tk-ph :is(button,select,textarea){font:inherit;box-sizing:border-box;max-width:100%;padding:6px 9px;border:1px solid GrayText;border-radius:7px;background:Canvas;color:CanvasText}',
        '.tk-ph :is(select,textarea){display:block;width:100%;margin:5px 0}.tk-ph button{margin:8px 6px 4px 0;cursor:pointer}',
        '.tk-ph button.primary{background:#1a5750;color:#fff}.tk-ph :disabled{opacity:.55;cursor:default}',
        '.tk-ph :focus-visible{outline:2px solid Highlight}.tk-ph pre{font:13px/1.6 monospace;white-space:pre-wrap;overflow-wrap:anywhere}',
        '.tk-ph pre span{display:block}.tk-ph [data-edit=add]{background:#19956225}.tk-ph [data-edit=remove]{background:#c6593626}',
        '.tk-ph aside{margin:12px 0;border-inline-start:3px solid #ba8537;padding:4px 10px}',
      ].join('\n');
      const button = (label, onClick, disabled = false, primary = false) =>
        h('button', { type: 'button', onClick, disabled, className: primary ? 'primary' : '' }, label);
      function Changes({ label, left, right }) {
        return h(React.Fragment, null, h('h3', null, label), left === right ? h('small', null, '変更なし') :
          h('pre', { 'aria-label': label + 'の行差分' }, diff(left, right).map(([sign, line], i) =>
            h('span', { key: i, 'data-edit': sign === '+' ? 'add' : sign === '-' ? 'remove' : 'same' }, sign + ' ' + line))));
      }
      function Preview({ state: s, restoring }) {
        const left = restoring ? s.draft : s.view, right = restoring ? s.view : s.draft;
        return h('article', { 'aria-label': '版の比較' },
          h('h3', null, restoring ? '草稿 → v' + s.pick + ' に復元' : 'v' + s.pick + ' → 草稿'),
          h('small', null, '− 削除 / ＋ 追加。空白と空行も区別します。'),
          h(Changes, { label: '依頼', left: left.task, right: right.task }),
          h(Changes, { label: '出力条件', left: left.format, right: right.format }),
          h('label', null, '保存版 v' + s.pick, h('textarea', { readOnly: true, spellCheck: false, rows: 4, value: compose(s.view) })));
      }
      function install(ctx) {
        const resets = new Set(), remote = ctx.remote[namespace];
        const connection = ctx.connection.generation;
        // The sidebar may restore the same tab ID with a new lifetime.
        const tabLives = new WeakMap();
        let nextLife = 0;
        ctx.on('connection/reset', () => { for (const reset of resets) reset(); });
        function Page({ sessionId, signal, channel }) {
          const [s, show] = React.useState(initial);
          const [busy, lock] = React.useState(false);
          const epoch = React.useRef(0), running = React.useRef(false);
          const live = React.useRef(false);
          const here = () => live.current && !signal.aborted && connection.getSnapshot()?.id === channel;
          React.useLayoutEffect(() => {
            live.current = true;
            function reset() { epoch.current++; running.current = false; show(initial); lock(false); }
            resets.add(reset);
            return () => { live.current = false; resets.delete(reset); epoch.current++; };
          }, []);
          React.useEffect(() => {
            if (!s.confirm) return;
            const timer = setTimeout(() => show(v => v.confirm === s.confirm
              ? { ...v, confirm: null, notice: '確認期限が切れました。' } : v),
              Math.max(0, s.confirm.until - Date.now()));
            return () => clearTimeout(timer);
          }, [s.confirm]);

          function change(patch) {
            if (!running.current && here()) show({ ...s, confirm: null, notice: '', ...patch });
          }
          function review(kind) {
            change({ confirm: { kind, until: Date.now() + 60000, owned: false } });
          }
          async function act(kind, pick = s.pick) {
            if (running.current || !here()) return;
            const commit = kind === 'save' || kind === 'restore';
            if (commit && (s.confirm?.kind !== kind || (kind === 'save' && !s.confirm.owned))) return;
            const current = ++epoch.current;
            const mounted = () => here() && current === epoch.current;
            const active = () => {
              const now = Date.now();
              return mounted() && (!commit || (now >= s.confirm.until - 60000 && now < s.confirm.until));
            };
            running.current = true;
            lock(true);
            let verified = false;
            try {
              const reply = await remote.scope(sessionId);
              const scopeNow = reply.value;
              check(mounted() && reply.ok && scope(scopeNow) && scopeNow
                && (!s.bound || (scopeNow.key === s.bound.key && scopeNow.profile === s.bound.profile)));
              verified = true;
              // The target is still the same. A deadline reached before the
              // transaction is not a scope change and cannot have written a row.
              if (!active()) {
                show({ ...s, confirm: null, notice: '確認期限が切れました。草稿を保持しました。' });
                return;
              }
              const result = await transact(scopeNow.key, {
                kind, pick, expected: s.rows, draft: s.draft, from: s.from, view: s.view,
              }, active);
              check(active());
              const next = { ...s, bound: scopeNow, confirm: null, blocked: false, notice: '' };
              if (kind === 'list') {
                const from = s.from && result[s.from - 1]?.id === s.rows[s.from - 1].id ? s.from : null;
                show({ ...next, rows: result, pick: null, view: null, from });
              } else if (kind === 'preview') show({ ...next, pick, view: result });
              else if (kind === 'restore') show({ ...next, draft: result, from: pick,
                notice: 'v' + pick + ' を草稿に復元しました。履歴にはまだ追加していません。' });
              else show({ ...next, rows: result, pick: result.length, view: s.draft,
                notice: 'このブラウザに v' + result.length + ' を保存しました。' });
            } catch {
              if (mounted()) show(verified
                ? { ...s, confirm: null, blocked: true, view: null, pick: null,
                  notice: '版の競合または保存状態が不明です。草稿を保持しました。履歴を再照合してください。' }
                : { ...initial, notice: '対象の会話と権限を確認できません。表示を破棄しました。' });
            } finally {
              if (mounted()) { running.current = false; lock(false); }
            }
          }
          const count = s.rows.length, ready = !busy && !s.blocked;
          const canSave = ready && saveable(s.draft) && count < limit &&
            (!count || (s.pick === count && s.view && !same(s.draft, s.view)));
          const field = (key, label, maxLength) => h('label', null, label, h('textarea', {
            value: s.draft[key], spellCheck: false, autoComplete: 'off', maxLength,
            rows: key === 'task' ? 5 : 3, disabled: busy || !!s.confirm,
            onChange: e => change({ draft: { ...s.draft, [key]: e.target.value }, from: null }),
          }));
          const confirmingSave = s.confirm?.kind === 'save';
          return h('section', { className: 'tk-ph', 'aria-label': title },
            h('style', null, css), h('h2', null, title),
            h('strong', null, '応答に使われた版：不明'),
            h('small', null, '自分で書いた公開用の文だけ。会話の入力欄や設定とは別です。送信・適用はしません。'),
            h('small', null, '保存先はこのブラウザの平文領域。同じサイトから読めます。秘密は入れないでください。閉じると未保存の編集は消えます。'),
            button(s.bound ? '履歴を再照合' : 'この会話の版一覧を開く', () => act('list'), busy || !!s.confirm, !s.bound),
            h('p', { role: 'status' }, busy ? '確認中…' : s.notice),
            s.bound && h(React.Fragment, null,
              h('small', null, 'プロファイル：', h('bdi', null, s.bound.profile), ' / 会話：', h('bdi', null, sessionId)),
              h('h3', null, s.blocked ? '保存版は未確認です。履歴を再照合してください。' : '保存版 ' + count + ' / ' + limit),
              !s.blocked && count > 0 && h('label', null, '比較する版', h('select', {
                disabled: !ready || !!s.confirm, value: s.pick ?? '',
                onChange: e => act('preview', Number(e.target.value)),
              }, h('option', { disabled: true, value: '' }, '本文を読む版を選択'),
              s.rows.map((r, i) => h('option', { key: r.id, value: i + 1 },
                'v' + (i + 1) + (i + 1 === count ? ' 最新' : '') + (r.from ? ' · v' + r.from + ' から復元' : '')
                  + ' · ' + new Date(r.time).toLocaleString('ja-JP'))).reverse())),
              field('task', '依頼', 8000), field('format', '出力条件（任意）', 2000),
              !body(s.draft) && h('small', null, '各欄180行以内。制御文字や不正な文字を除いてください。'),
              h('label', null, '草稿のプレビュー', h('textarea', { readOnly: true, spellCheck: false, rows: 5, value: compose(s.draft) })),
              h('small', null, '出力条件があれば空行でつなぎます。変数やリンクは展開しません。'),
              s.view && body(s.draft) && h(Preview, { state: s, restoring: s.confirm?.kind === 'restore' }),
              s.confirm ? h('aside', { 'aria-label': '最終確認' },
                h('strong', null, confirmingSave ? 'v' + (count + 1) + ' として新しく保存しますか？'
                  : '未保存の草稿を v' + s.pick + ' に置き換えますか？'),
                h('small', null, '対象：' + s.bound.profile + ' / ' + sessionId + ' · 現在 ' + (count ? 'v' + count : '保存なし')),
                confirmingSave && h('label', null, h('input', { type: 'checkbox', disabled: busy, checked: s.confirm.owned,
                  onChange: e => change({ confirm: { ...s.confirm, owned: e.target.checked } }) }),
                '私の書いた公開してよい文だけを保存します'),
                button(confirmingSave ? 'この版を保存' : '草稿だけを置き換える', () => act(s.confirm.kind),
                  busy || (confirmingSave && !s.confirm.owned), true),
                button('取り消す', () => change({}), busy))
                : h(React.Fragment, null,
                  !s.blocked && count > 0 && s.pick !== count && h('small', null, '新規保存の前に最新の v' + count + ' との差分を確認してください。'),
                  !s.blocked && count === limit && h('small', null, '保存上限です。過去の版は自動削除しません。'),
                  button('保存内容を確認', () => review('save'), !canSave, true),
                  s.view && button('この版の復元を確認', () => review('restore'),
                    !ready || !body(s.draft) || same(s.draft, s.view)))));
        }
        function Tab({ sessionId, useTabInfo }) {
          const { tab } = useTabInfo();
          const channel = React.useSyncExternalStore(React.useCallback(notify => {
            const off = connection.subscribe(notify);
            tab.signal.addEventListener('abort', notify, { once: true });
            return () => { off(); tab.signal.removeEventListener('abort', notify); };
          }, [tab.signal]), () => tab.signal.aborted ? undefined : connection.getSnapshot()?.id);
          if (!tab.visible || tab.signal.aborted) return null;
          if (channel === undefined) return h('p', { role: 'status' },
            '接続待ちです。保存中だった場合は、再接続後に履歴を確認してください。');
          if (!tabLives.has(tab.signal)) tabLives.set(tab.signal, ++nextLife);
          return h(Page, { key: JSON.stringify([sessionId, tab.id, tabLives.get(tab.signal), channel]),
            sessionId, signal: tab.signal, channel });
        }
        ctx.remoteAccess.whenAccess(namespace + '/scope', function* () {
          const slot = 'sidebar.right.pane.tab';
          yield ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key: pkg }, Tab));
          yield ctx.sidebarRightTabs.register({ id: pkg, kind: 'tobkiri-public-prompt-history', title: () => title,
            guide: [{ id: 'open', order: 165, title: () => title, description: () => '自分の公開用草稿をローカルで比較・復元' }] });
        });
      }
      return { inject: ['remote'], async apply(ctx) {
        if (!ctx.remote.$host.isLoopback) return;
        await ctx.remote.$mount(wire);
        ctx.inject(['connection', 'remote', 'remote.' + namespace, 'remoteAccess', 'slots', 'sidebarRightTabs'], install);
      } };
    },
  });
})();
