// A DSH Web client module. Layout state never contains a Session title,
// message, cwd, access token or raw Session ID. Reading never retains a Session.
window.__ModuleLoader__.load({
  id: 'dsh-tobkiri-history-groups',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'tobkiri-history-groups';
    const MAX = 512;
    const LIMIT = 512 * 1024;
    const folder = id => /^g:[a-f0-9]{32}$/.test(id);
    const thread = id => /^s:[a-f0-9]{64}$/.test(id);
    const validName = s => typeof s === 'string' && s.trim() === s && s.length > 0 && s.length <= 80 &&
      !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s);
    function check(ok, message = '配置データが正しくありません。') {
      if (!ok) throw new Error(message);
    }

    // Only these exact fields can make a round trip through import/export.
    // Sibling order is the relative order in the unfiltered array.
    function validate(items) {
      check(Array.isArray(items) && items.length <= MAX, '配置は合計512件までです。');
      const byId = new Map(), names = new Set();
      for (const node of items) {
        check(node && typeof node.id === 'string' && !byId.has(node.id));
        const isGroup = folder(node.id);
        check(isGroup ? validName(node.name) : thread(node.id), '名前または会話 ID が不正です。');
        check(Object.keys(node).length === (isGroup ? 3 : 2));
        check(node.parent === null ? isGroup : typeof node.parent === 'string' && folder(node.parent));
        if (isGroup) {
          const scope = node.parent + ':' + node.name.normalize('NFKC').toLowerCase();
          check(!names.has(scope), '同じ階層に同名のグループがあります。名前を変更してください。');
          names.add(scope);
        }
        byId.set(node.id, node);
      }
      for (const node of items) {
        let parent = node.parent, depth = folder(node.id) ? 1 : 0;
        while (parent !== null) {
          check(byId.has(parent), '親グループがありません。');
          check(++depth <= 8, '循環または8階層を超える配置です。');
          parent = byId.get(parent).parent;
        }
      }
      return items;
    }
    function decode(raw) {
      check(typeof raw === 'string' && raw.length <= LIMIT);
      const doc = JSON.parse(raw);
      check(doc && doc.schema === 1 && Object.keys(doc).length === 3 &&
        Number.isSafeInteger(doc.version) && doc.version >= 0 && doc.version < Number.MAX_SAFE_INTEGER);
      validate(doc.items);
      return doc;
    }
    function encode(items, version) {
      const raw = JSON.stringify({ schema: 1, version, items: validate(items) });
      decode(raw);
      return raw;
    }
    function read(snapshot) {
      if (snapshot?.status !== 'ready' || !snapshot.value || !Number.isSafeInteger(snapshot.revision)) return null;
      const raw = snapshot.value.layout;
      const head = { raw, revision: snapshot.revision };
      try {
        head.doc = raw === undefined ? { schema: 1, version: 0, items: [] } : decode(raw);
      } catch { head.doc = null; } // Missing is new; malformed is never empty.
      return head;
    }
    const same = (a, b) => !!a && !!b && a.revision === b.revision && a.raw === b.raw;

    // One operation edits only its named nodes; filtering is never a data source.
    function change(items, op) {
      const { id, parent } = op;
      const row = items.find(n => n.id === id);
      let next;
      switch (op.kind) {
        case 'create':
          check(folder(id) && !row);
          next = [...items, { id, parent, name: op.name.trim() }];
          break;
        case 'rename':
          check(row && folder(id));
          next = items.map(n => n !== row ? n : { ...n, name: op.name.trim() });
          break;
        case 'place':
          check(row || thread(id));
          if (row?.parent === parent) return items;
          next = [...items.filter(n => n !== row), { ...(row ?? { id }), parent }];
          break;
        case 'release':
          check(row && thread(id));
          next = items.filter(n => n !== row);
          break;
        case 'remove': {
          check(row && folder(id));
          // Promote direct children in place. At the root, only direct
          // session shortcuts are released. No Session is ever deleted.
          const promoted = items.filter(n => n.parent === id && (row.parent || folder(n.id)))
            .map(n => ({ ...n, parent: row.parent }));
          next = items.flatMap(n => n === row ? promoted : n.parent === id ? [] : [n]);
          break;
        }
        case 'swap': {
          const other = items.find(n => n.id === op.other);
          check(row && other && row.parent === other.parent);
          next = items.map(n => n === row ? other : n === other ? row : n);
          break;
        }
        default: throw new Error('未対応の操作です。');
      }
      return validate(next);
    }

    class Draft {
      constructor(head) { this.load(head); }
      load(head) {
        this.base = head;
        this.items = head.doc?.items ?? null;
        this.history = [];
        this.error = '';
        this.busy = false;
      }
      get dirty() { return this.items !== null && this.items !== this.base.doc?.items; }
      edit(next) {
        if (next === this.items) return;
        validate(next);
        this.history = [...this.history.slice(-19), this.items];
        this.items = next;
        this.error = '';
      }
      undo() {
        if (this.history.length) this.items = this.history.pop();
        this.error = '';
      }
      // Only after comparing the two versions and asking which to keep.
      rebase(head) {
        check(this.items !== null && head.doc);
        this.base = head;
        this.history = [];
        this.error = '';
      }
      export() { return encode(this.items, this.base.doc?.version ?? 0); }
      async save(form) {
        if (this.busy || !this.dirty) return false;
        this.busy = true;
        try {
          const snapshot = form.getSnapshot();
          check(snapshot.writable && same(read(snapshot), this.base));
          const version = (this.base.doc?.version ?? 0) + 1;
          const value = encode(this.items, version);
          const ok = await form.mutate([{ op: 'set', path: ['layout'], value }], this.base.revision);
          const after = read(form.getSnapshot());
          check(ok && after?.doc && after.raw === value);
          this.base = after;
          this.items = after.doc.items;
          this.error = '';
          return true;
        } catch {
          this.error = '未保存。保存できませんでした。再試行するか配置を書き出してください。';
          return false;
        } finally { this.busy = false; }
      }
    }

    async function sessionKey(id) {
      const input = new TextEncoder().encode(NS + ':v1:' + id);
      const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
      return 's:' + Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
    }
    function eligible(list, workspace, id) {
      if (!id || list.phase !== 'ready' || workspace.phase !== 'ready' || workspace.state === 'error' ||
          !list.ids.includes(id) || workspace.archivedSessionIds.includes(id)) return false;
      const row = list.byId[id];
      return row?.id === id && !row.blank && row.origin !== 'subagent';
    }
    function flatten(items, names, search) {
      const term = search.trim().normalize('NFKC').toLowerCase();
      const rows = [];
      function visit(parent, depth, path, showAll) {
        for (const node of items.filter(n => n.parent === parent)) {
          const name = node.name ?? names.get(node.id)?.title;
          if (name === undefined) continue;
          const self = showAll || name.normalize('NFKC').toLowerCase().includes(term);
          const row = { ...node, label: name, depth, path: path + name };
          const at = rows.length;
          if (folder(node.id)) visit(node.id, depth + 1, row.path + ' / ', self);
          if (self || rows.length !== at) rows.splice(at, 0, row);
        }
      }
      visit(null, 0, '', !term);
      return rows;
    }

    const styles = '.tg117{font:14px/1.5 system-ui,sans-serif;color-scheme:light dark;color:CanvasText;' +
      'background:Canvas;border:1px solid color-mix(in srgb,currentColor 20%,transparent);border-radius:18px;' +
      'box-sizing:border-box;width:min(820px,94vw);max-height:90dvh;overflow:auto;padding:20px;margin:auto;pointer-events:auto}' +
      '.tg117::backdrop{background:#11182773}.tg117 *{box-sizing:border-box}.tg117 h2{font-size:19px;margin:0}' +
      '.tg117 p{margin:6px 0}.tg117 .bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:10px 0}' +
      '.tg117 :is(input,select,button){font:inherit;color:inherit;background:transparent;border:1px solid ' +
      'color-mix(in srgb,currentColor 24%,transparent);border-radius:8px;padding:7px 10px;max-width:100%;min-width:0}' +
      '.tg117 button{cursor:pointer}.tg117 button:disabled{opacity:.45;cursor:default}' +
      '.tg117 :focus-visible{outline:2px solid #4084ed;outline-offset:1px}.tg117 button.primary{background:#175ad5;color:white}' +
      '.tg117 .columns{display:grid;grid-template-columns:1.2fr 1fr;gap:16px}.tg117 .columns>*{min-width:0}' +
      '.tg117 .tree{max-height:36dvh;min-height:120px;overflow:auto;padding:2px}' +
      '.tg117 .tree button{text-align:left;display:block;width:100%;border:0;overflow-wrap:anywhere}' +
      '.tg117 button:not(.primary):is([aria-pressed=true],:not(:disabled):hover){background:color-mix(in srgb,#4386ec 20%,transparent)}' +
      '.tg117 .pane{border-radius:10px;padding:12px;background:color-mix(in srgb,currentColor 5%,transparent);overflow-wrap:anywhere}' +
      '.tg117 .warning{border-left:4px solid #d78113;padding:6px 10px;overflow-wrap:anywhere}' +
      '.tg117 .full{width:100%}.tg117 small{opacity:.8}.tg117 option{color:CanvasText;background:Canvas}' +
      '@media(max-width:620px){.tg117 .columns{grid-template-columns:1fr}.tg117 .tree{max-height:26dvh}.tg117{padding:12px}}';

    function useStore(store) {
      const subscribe = React.useCallback(fn => store.subscribe(fn), [store]);
      return React.useSyncExternalStore(subscribe, () => store.getSnapshot());
    }

    // Resolve only saved references and the explicitly requested row. This
    // hook runs exclusively while the person has opened the local dialog.
    function useTitles(list, workspace, items, target) {
      const [keys, setKeys] = React.useState(new Map());
      const wanted = JSON.stringify(items.filter(n => thread(n.id)).map(n => n.id).sort());
      const catalog = wanted === '[]' ? '[]' : JSON.stringify(list.ids);
      React.useEffect(() => {
        let closed = false;
        const collect = async () => {
          const pending = new Set(JSON.parse(wanted)), ids = JSON.parse(catalog);
          const found = new Map();
          if (target) {
            const key = await sessionKey(target);
            found.set(key, target);
            pending.delete(key);
          }
          for (let i = 0; !closed && pending.size && i < ids.length; i += 32) {
            await Promise.all(ids.slice(i, i + 32).map(async id => {
              const key = await sessionKey(id);
              if (pending.delete(key)) found.set(key, id);
            }));
          }
          if (!closed) setKeys(found);
        };
        void collect().catch(() => { if (!closed) setKeys(new Map()); });
        return () => { closed = true; };
      }, [wanted, catalog, target]);
      const names = new Map();
      for (const [key, id] of keys) {
        if (eligible(list, workspace, id)) names.set(key, { id, title: list.byId[id].title || '無題の会話' });
      }
      return names;
    }

    function download(raw) {
      const url = URL.createObjectURL(new Blob([raw], { type: 'application/json' }));
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = 'history-groups.json';
        link.click();
      } finally { setTimeout(() => URL.revokeObjectURL(url), 10000); }
    }

    function mount(ctx) {
      const listeners = new Set();
      let request, draft, form, returning;
      function refresh() { for (const fn of listeners) fn(); }
      function watch(fn) { listeners.add(fn); return () => listeners.delete(fn); }
      function open(target, button) {
        form = ctx.configForms.get(NS);
        const head = read(form.getSnapshot());
        if (head && (!draft || (!draft.dirty && !same(draft.base, head)))) draft = new Draft(head);
        returning = undefined;
        request = { target, footer: button && { button, list: ctx.sessions.list.getSnapshot() } };
        refresh();
      }
      function close() { request = undefined; refresh(); }
      function Overlay() {
        const current = React.useSyncExternalStore(watch, () => request);
        return current ? h(Editor, current) : null;
      }
      function Footer({ wide }) {
        const dirty = React.useSyncExternalStore(watch, () => Boolean(draft?.dirty));
        const title = '履歴グループ' + (dirty ? '（未保存）' : '');
        return h('button', {
          type: 'button', title, 'aria-label': title, onClick: e => open(undefined, e.currentTarget),
          style: { display: 'flex', alignItems: 'center', padding: '8px 10px', gap: '8px',
            cursor: 'pointer', color: 'inherit', font: 'inherit', borderRadius: '8px' },
        }, h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.7, 'aria-hidden': true },
        h('path', { d: 'M3 4h7l2 3h9v5H3zM6 12v7h4M11 16h10v6H11z' })), wide ? title : null);
      }
      function Menu({ sessionId, useMenuOpenState }) {
        const [, setMenuOpen] = useMenuOpenState();
        return h('button', { type: 'button', role: 'menuitem',
          onClick: () => { setMenuOpen(false); open(sessionId); } }, '履歴グループに配置…');
      }

      function Editor({ target, footer }) {
        const settings = useStore(form);
        const head = read(settings);
        if (head && !draft) draft = new Draft(head);
        const list = useStore(ctx.sessions.list), workspace = useStore(ctx.workspaces.list);
        const [notice, tell] = React.useState('');
        const [search, setSearch] = React.useState('');
        const [picked, setPicked] = React.useState();
        const [confirm, ask] = React.useState();
        const [newName, setNewName] = React.useState('');
        const [newParent, setNewParent] = React.useState('');
        const [destination, setDestination] = React.useState('');
        const [, update] = React.useReducer(i => i + 1, 0);
        const modal = React.useRef(), file = React.useRef();
        React.useEffect(() => {
          const dialog = modal.current;
          dialog.showModal();
          return () => {
            dialog.close();
            if (!footer || returning !== footer) return;
            returning = undefined;
            const { button, list } = footer, doc = dialog.ownerDocument;
            if (doc.activeElement === doc.body && doc.hasFocus() && list.phase === 'ready' &&
                list === ctx.sessions.list.getSnapshot() && button.isConnected && button.ownerDocument === doc &&
                !doc.querySelector('dialog[open], [aria-modal="true"], [data-menu-popup], [role="menu"]') &&
                !button.closest('[hidden], [inert], [aria-hidden="true"], :disabled, [aria-disabled="true"]') &&
                button.getClientRects().length) button.focus({ preventScroll: true });
          };
        }, [footer]);
        const items = draft?.items ?? [];
        const names = useTitles(list, workspace, items, target);
        const targetKey = target && [...names].find(([, row]) => row.id === target)?.[0];
        const active = picked ?? targetKey;
        const selected = items.find(n => n.id === active);
        const group = selected && folder(active);
        const ref = names.get(active);
        const rows = flatten(items, names, search);
        const folders = flatten(items, names, '').filter(n => folder(n.id));
        const siblings = rows.filter(n => n.parent === selected?.parent);
        const index = siblings.findIndex(n => n.id === active);
        const invalid = draft && !draft.items;
        const conflict = draft && head && !same(head, draft.base);
        const busy = Boolean(draft?.busy);
        const dismiss = !footer ? close : () => {
          if (busy || request?.footer !== footer) return;
          const dialog = modal.current;
          if (dialog?.contains(dialog.ownerDocument.activeElement)) returning = footer;
          close();
        };
        const locked = busy || !!confirm || !draft;
        const dirty = Boolean(draft?.dirty);
        function render(message) { tell(message); update(); refresh(); }
        function select(id) { setPicked(id); setDestination(''); }
        function changeDraft(op, msg, next = active) {
          try {
            draft.edit(change(items, op));
            select(next);
            render(msg);
            return true;
          } catch (e) { tell(e.message); return false; }
        }
        function permitted(id) {
          return eligible(ctx.sessions.list.getSnapshot(), ctx.workspaces.list.getSnapshot(), id);
        }
        function move() {
          if (ref && !permitted(ref.id)) return tell('会話を現在表示できません。');
          const parent = destination || null;
          const dest = folders.find(g => g.id === parent)?.path ?? '最上位';
          changeDraft({ kind: 'place', id: active, parent }, dest + ' に配置しました。');
        }
        function beforeMove(id) {
          for (let g = id; g; g = items.find(n => n.id === g)?.parent) if (g === active) return false;
          return true;
        }
        const button = (text, onClick, disabled = false, props = {}) =>
          h('button', { type: 'button', disabled: locked || disabled, onClick, ...props }, text);
        function destinations(value, onChange, label, allowRoot, options = folders) {
          return h('select', { value, onChange: e => onChange(e.target.value), 'aria-label': label },
            h('option', { value: '' }, allowRoot ? '最上位' : '移動先を選択'),
            options.map(g => h('option', { key: g.id, value: g.id }, g.path)));
        }
        function add() {
          const id = 'g:' + crypto.randomUUID().replaceAll('-', '');
          const next = targetKey && !items.some(n => n.id === targetKey) ? targetKey : id;
          if (!changeDraft({ kind: 'create', id, parent: newParent || null, name: newName }, 'グループを作成しました。', next)) return;
          setNewName('');
          setSearch('');
          if (next === targetKey) setDestination(id);
        }
        async function save() {
          const result = draft.save(form);
          render('保存中…');
          const ok = await result;
          render(ok ? '表示配置を保存しました。' : draft.error);
        }
        function adopt(useMine) {
          const remote = read(form.getSnapshot());
          if (!same(head, remote)) return tell('さらに更新がありました。もう一度確認してください。');
          if (useMine) draft.rebase(remote);
          else draft.load(remote);
          select(undefined); setNewParent(''); setSearch('');
          render(useMine ? '編集中の配置を選択しました。保存すると保存版を置き換えます。' : '保存版を読み込みました。');
        }
        async function upload(event) {
          const chosen = event.target.files[0];
          event.target.value = '';
          if (!chosen) return;
          try {
            check(chosen.size <= LIMIT);
            const doc = decode(await chosen.text());
            ask({ title: 'ファイルの配置（' + doc.items.length + ' 件）で編集中の配置を置き換えますか？',
              run: () => { draft.edit(doc.items); select(undefined); setNewParent(''); render('復旧案を読み込みました。'); } });
          } catch { tell('復旧できません。書き出した配置 JSON を選んでください。'); }
        }

        const actions = group || ref ? h('section', { className: 'pane' },
          h('strong', null, group ? selected.name : ref.title),
          h('p', null, selected ? '現在：' + (folders.find(g => g.id === selected.parent)?.path ?? '最上位') : 'まだ配置されていません'),
          group && h('form', {
            key: selected.id + ':' + selected.name, className: 'bar', onSubmit: e => {
              e.preventDefault();
              if (!locked) changeDraft({ kind: 'rename', id: active, name: e.currentTarget.elements.namedItem('rename').value },
                'グループ名を変更しました。');
            },
          }, h('input', { name: 'rename', defaultValue: selected.name, maxLength: 80, required: true, 'aria-label': '新しいグループ名' }),
          h('button', { disabled: locked }, '改名')),
          h('div', { className: 'bar' },
            destinations(destination, setDestination, '移動先', group, folders.filter(g => beforeMove(g.id))),
            button('移動', move, (!group && !destination) || (selected && selected.parent === (destination || null)))),
          selected && h('div', { className: 'bar' }, [-1, 1].map(dir => {
            const other = index >= 0 && siblings[index + dir];
            return button(dir < 0 ? '↑ 上へ' : '↓ 下へ', () => changeDraft({
              kind: 'swap', id: active, other: other.id,
            }, '表示順を変更しました。'), !other, { key: dir });
          })),
          group ? button('グループを削除', () => ask({
            title: 'このグループだけを削除しますか？ 子は1階層上へ移し、最上位に出た会話は配置を解除します。会話とファイルは残ります。',
            run: () => { changeDraft({ kind: 'remove', id: active }, 'グループを削除しました。', null); setNewParent(''); },
          })) : h('div', { className: 'bar' },
            selected && button('配置を解除', () => changeDraft({ kind: 'release', id: active }, '表示上の配置を解除しました。', null)),
            button('会話を開く', () => {
              if (!permitted(ref.id)) return tell('会話を現在表示できません。');
              ctx.uiWorkspace.openSession(ref.id);
              close();
            })))
          : h('div', { className: 'pane' }, target && !targetKey ? 'この会話は現在表示できません。'
            : 'グループや会話を選ぶと、移動や並べ替えができます。新しい会話は履歴行のメニューから追加します。');

        const feedback = busy ? '保存中' : conflict ? '別のウィンドウで更新されました。'
          : !head ? '設定を取得できません。' : invalid ? '保存した配置を読み取れません。'
          : dirty ? '未保存' : '保存版 ' + draft.base.doc.version;
        return h('dialog', {
          ref: modal, role: 'dialog', 'aria-modal': 'true', 'aria-label': '履歴グループ', className: 'tg117',
          onCancel: e => { e.preventDefault(); if (confirm) ask(null); else if (!busy) dismiss(); },
        },
        h('style', null, styles),
        h('div', { className: 'bar' },
          h('h2', { style: { flex: 1 } }, '履歴グループ'),
          h('button', { type: 'button', disabled: busy, onClick: dismiss }, '閉じる')),
        h('small', null, '表示専用。Project 所属や作業ディレクトリ、ファイルは変わりません。'),
        h('p', { role: 'status', 'aria-live': 'polite', 'aria-atomic': true },
          feedback, dirty && (conflict || !head) ? ' 未保存' : '',
          notice && !(notice === '表示配置を保存しました。' && (conflict || !head)) ? '　' + notice : ''),
        draft && !invalid && h(React.Fragment, null,
          h('div', { className: 'bar' },
            h('input', { value: newName, 'aria-label': 'グループ名', placeholder: 'グループ名', maxLength: 80,
              onChange: e => setNewName(e.target.value) }),
            destinations(newParent, setNewParent, '作成先', true),
            button('作成', add, !newName.trim()),
            targetKey && targetKey !== active && button('選択した会話に戻る', () => select(targetKey))),
          h('div', { className: 'columns' },
            h('div', null,
              h('input', { className: 'full', type: 'search', 'aria-label': '表示を絞り込む', placeholder: '名前で絞り込み',
                value: search, onChange: e => setSearch(e.target.value) }),
              h('div', { className: 'tree', 'aria-label': '表示配置' },
                !rows.length && h('p', null, search ? '一致する項目がありません' : 'グループを作成して、会話を配置できます。'),
                rows.map(r => button((folder(r.id) ? '▾ ' : '・') + r.label, () => select(r.id), false,
                  { key: r.id, style: { paddingInlineStart: 6 + r.depth * 16 }, 'aria-pressed': r.id === active, title: r.path })))),
            actions)),
        invalid && h('p', { className: 'warning' }, '自動上書きは行いません。以前の配置ファイルから復旧するか、確認して初期化してください。'),
        conflict && h('section', { className: 'warning' },
          h('p', null, head.doc ? '保存版 ' + head.doc.version + '：' + head.doc.items.length + ' 件' : '更新された保存版が壊れています。'),
          head.doc && h('details', null, h('summary', null, '保存版の並びを見る'),
            flatten(head.doc.items, names, '').map(r => h('div', { key: r.id }, r.path))),
          h('div', { className: 'bar' },
            button('保存版を採用', () => ask({ title: '編集中の変更を破棄して、保存版を読み込みますか？', run: () => adopt(false) })),
            head.doc && !invalid && button('編集中の版を採用', () => ask({
              title: '編集中の配置を残しますか？ 次の保存で相手の変更を置き換えます。', run: () => adopt(true),
            })))),
        confirm && h('div', { className: 'warning' },
          h('p', null, confirm.title),
          h('div', { className: 'bar' },
            h('button', { type: 'button', autoFocus: true, onClick: () => ask(null) }, 'キャンセル'),
            h('button', { type: 'button', onClick: () => { ask(null); confirm.run(); } }, '確認して続ける'))),
        draft && h('div', { className: 'bar' },
          button('配置を元に戻す', () => {
            draft.undo(); select(undefined); setNewParent(''); render('表示配置を1つ戻しました。Project 所属は変わりません。');
          }, !draft.history.length),
          !invalid && button('配置を書き出す', () => {
            try { download(draft.export()); tell('会話本文を含まない配置の書き出しを開始しました。'); }
            catch { tell('配置を書き出せませんでした。'); }
          }),
          button('ファイルから復旧', () => file.current.click(), conflict),
          h('input', { type: 'file', hidden: true, ref: file, accept: '.json,application/json', onChange: upload }),
          invalid && button('初期化', () => ask({
            title: '壊れた配置を空にしますか？ 保存するまで元のデータは置き換わりません。',
            run: () => { draft.edit([]); select(undefined); render('空の配置を準備しました。'); },
          }), conflict),
          !invalid && button(draft.error ? '保存を再試行' : '保存', save,
            !dirty || conflict || !head || !settings.writable, { className: 'primary' })),
        head && !settings.writable && h('p', null, '設定は読み取り専用です。変更は書き出して保管してください。'),
        dirty && h('small', null, '閉じても編集内容はこの画面に残ります。再読み込みする前に保存または書き出してください。'));
      }
      for (const [name, Component, order] of [
        ['sidebar.footer.action', Footer, 90],
        ['sidebar.workspaces.session.menu.item', Menu, 120],
        ['shell.overlay', Overlay, 410],
      ]) {
        ctx.slots.inject(name, () => ctx.slots.register({ name, id: NS, order }, Component));
      }
    }
    return {
      inject: [],
      apply(ctx) {
        if (['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname) && crypto.subtle) {
          ctx.inject(['slots', 'sessions', 'workspaces', 'uiWorkspace', 'configForms'], mount);
        }
      },
      layout: { change, validate, encode, decode, read, same, Draft, flatten, sessionKey, eligible },
    };
  },
});
