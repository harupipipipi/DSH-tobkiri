// Same strict Typert descriptors on both sides. Requiring this entry from
// the Host exposes only the wire contract, never a UI or Session binding.
(() => {
  const pkg = 'dsh-tobkiri-project-pins';
  const namespace = 'tobkiriProjectPins';
  const id = v => typeof v === 'string' && v.trim() && v.length <= 256 && !/[\x00-\x1f\x7f]/.test(v);
  const revision = v => Number.isSafeInteger(v) && v >= 0;
  function codec(name, valid) {
    return {
      mode: 'strict', typeSymbol: pkg + '#' + name,
      create: () => ({ parse(value) {
        if (!valid(value)) throw Error('Invalid project pin ' + name);
        return value;
      } }),
    };
  }
  const fields = { workspaceId: id, sessionId: id, pinned: v => typeof v === 'boolean', revision };
  const result = codec('snapshot', v => v && typeof v.conflict === 'boolean' && revision(v.revision)
    && Array.isArray(v.sessionIds) && v.sessionIds.length <= 1024 && v.sessionIds.every(id));
  const endpoint = (method, names) => ({
    id: pkg + '#' + namespace + '/' + method, namespace, method, service: namespace,
    invocation: { kind: 'direct' }, result,
    parameters: names.map(name => ({ source: 'json', name, wire: name, codec: codec(name, fields[name]) })),
  });
  const wire = { package: pkg, descriptors: [
    endpoint('read', ['workspaceId']),
    endpoint('change', ['workspaceId', 'sessionId', 'pinned', 'revision']),
  ] };
  if (typeof window === 'undefined') { module.exports = wire; return; }

  window.__ModuleLoader__.load({
    id: pkg,
    factory(require) {
      const React = require('react');
      const h = React.createElement;
      function useSnapshot(source) {
        return React.useSyncExternalStore(
          React.useCallback(listener => source.subscribe(listener), [source]),
          () => source.getSnapshot(),
        );
      }
      function button(label, onClick, props) {
        return h('button', { type: 'button', onClick, ...props }, label);
      }
      function shortIds(ids) {
        const suffixes = new Map();
        for (const id of ids) {
          const tail = id.slice(-8);
          suffixes.set(tail, !suffixes.has(tail));
        }
        return id => suffixes.get(id.slice(-8)) ? id.slice(-8) : id;
      }
      const dialogName = 'プロジェクト内のピン';
      const css = `
        .tk-project-pins { box-sizing:border-box; margin:auto; width:min(36rem,94vw);
          max-height:85dvh; padding:20px; color:CanvasText; background:Canvas;
          border:1px solid GrayText; border-radius:16px; font:normal 14px/1.5 system-ui,sans-serif }
        .tk-project-pins::backdrop { background:rgb(0 0 0 / 36%) }
        .tk-project-pins button, .tk-project-pins select, .tk-project-pins input { font:inherit; color:inherit;
          background:Canvas; padding:5px 9px; border:1px solid GrayText; border-radius:8px; cursor:pointer }
        .tk-project-pins button:not(:disabled):hover { background:ButtonFace; text-decoration:underline }
        .tk-project-pins button:disabled { opacity:.55; cursor:wait }
        .tk-project-pins button:focus-visible, .tk-project-pins select:focus-visible { outline:2px solid Highlight }
        .tk-project-pins select { min-width:0; flex:1 }
        .tk-project-pins input { width:100%; box-sizing:border-box; cursor:text }
        .tk-project-pins header, .tk-project-pins label, .tk-project-pins article {
          display:flex; gap:10px; align-items:center; justify-content:space-between; margin:8px 0 }
        .tk-project-pins h2 { font-size:18px; font-weight:600 }
        .tk-project-pins h3 { margin-top:14px; font-weight:600 }
        .tk-project-pins article { padding:7px 0; border-top:1px solid color-mix(in srgb,GrayText 32%, transparent) }
        .tk-project-pins article div { min-width:0; flex:1 }
        .tk-project-pins .tk-rows { max-height:48dvh; overflow-y:auto; overflow-wrap:anywhere }
        .tk-project-pins .tk-session { text-align:start; padding:0; border:none; overflow-wrap:anywhere }
        .tk-project-pins small { display:block; opacity:.78; margin-top:3px }
      `;

      function install(ctx) {
        const rpc = ctx.remote.tobkiriProjectPins;
        const projects = ctx.workspaces.list;
        // One mounted sidebar launcher; menus pass the captured identities,
        // never the active tab or a title which another workspace may share.
        let show;
        function Members({ project, archived, global, close, selected }) {
          const { workspaceId } = project;
          const sessions = useSnapshot(ctx.sessions.list);
          const [query, setQuery] = React.useState('');
          const [state, setState] = React.useState({ busy: true });
          const current = React.useRef(0);
          const locked = React.useRef(false);
          const chosen = React.useRef(null);
          React.useLayoutEffect(() => {
            chosen.current?.scrollIntoView({ block: 'nearest' });
          }, [state.pins, selected]);
          async function request(change) {
            if (locked.current) return;
            locked.current = true;
            const version = ++current.current;
            setState(old => ({ pins: old.pins, busy: true }));
            try {
              const reply = change
                ? await rpc.change(workspaceId, change.id, change.pinned, state.pins.revision)
                : await rpc.read(workspaceId);
              if (version !== current.current) return;
              if (!reply.ok) throw Error('Not acknowledged');
              setState({ pins: reply.value });
            } catch {
              // A lost reply need not mean the write failed. Do not offer a
              // second toggle or show a guessed state before reading again.
              if (version === current.current) setState({ error: change
                ? '保存を確認できません。再読込してください。' : 'ピンを取得できません。再読込してください。' });
            } finally {
              if (version === current.current) locked.current = false;
            }
          }
          React.useEffect(() => {
            void request();
            return () => { current.current++; locked.current = false; };
          }, [workspaceId]);
          const local = new Set(state.pins?.sessionIds);
          const all = new Set(global);
          const hidden = new Set(archived);
          const rows = project.sessionIds.map(id => sessions.byId[id]).filter(row => row
            && row.origin !== 'side' && row.origin !== 'subagent' && !hidden.has(row.id) && !row.blank
            && row.displayTitle.toLowerCase().includes(query.trim().toLowerCase()));
          const titles = new Map();
          for (const row of rows) titles.set(row.displayTitle, (titles.get(row.displayTitle) || 0) + 1);
          const identify = shortIds(project.sessionIds);

          function render(row) {
            const { id, displayTitle } = row;
            const pinned = local.has(id);
            const known = pinned || row.projectionValues?.sessionListMetadata?.blank === false;
            const duplicate = titles.get(displayTitle) > 1;
            return h('article', { key: id, 'aria-label': displayTitle, ref: selected === id ? chosen : null },
              h('div', null,
                button(displayTitle, () => { close(); ctx.uiWorkspace.openSession(id); },
                  { className: 'tk-session', title: '会話を開く', disabled: state.busy }),
                h('small', null, [
                  selected === id && '選択中', duplicate && 'ID: ' + identify(id),
                  all.has(id) ? '全体にピン済み' : '全体未固定',
                  !known && '会話の状態未確認',
                ].filter(Boolean).join(' · '))),
              button(pinned ? 'ここから外す' : 'ここに固定',
                () => request({ id, pinned: !pinned }), { disabled: state.busy || !known }));
          }
          function group(title, members) {
            return h('section', { 'aria-label': title }, h('h3', null, title + ' (' + members.length + ')'),
              members.length ? members.map(render) : h('small', null, 'なし'));
          }
          return h(React.Fragment, null,
            h('header', null,
              h('span', { role: state.error ? 'alert' : 'status' }, state.error || (state.busy
                ? '確認中…' : state.pins?.conflict ? '別の更新がありました。最新の一覧をご確認ください。' : '全体のピンは変更しません。')),
              button('再読込', () => request(), { disabled: state.busy })),
            h('input', { type: 'search', placeholder: '会話名で絞り込む', 'aria-label': '会話名で絞り込む',
              value: query, onChange: event => setQuery(event.target.value) }),
            state.pins && h('div', { className: 'tk-rows' },
              group('ここに固定した会話', rows.filter(row => local.has(row.id))),
              group('その他の会話', rows.filter(row => !local.has(row.id)))));
        }
        function Dialog({ target, close }) {
          const snapshot = useSnapshot(projects);
          const [id, select] = React.useState(target.workspaceId);
          const ref = React.useRef(null);
          React.useLayoutEffect(() => {
            const dialog = ref.current;
            dialog.showModal();
            return () => dialog.close();
          }, []);
          const project = snapshot.items.find(item => item.workspaceId === id);
          const identify = shortIds(snapshot.items.map(item => item.workspaceId));
          return h('dialog', { ref, className: 'tk-project-pins', 'aria-label': dialogName,
            onCancel: event => { event.preventDefault(); close(); } },
            h('style', null, css),
            h('header', null, h('h2', null, dialogName), button('閉じる', close)),
            h('label', null, 'ワークスペース', h('select', { value: project ? id : '',
              onChange: event => select(event.target.value) },
              !project && h('option', { value: '', disabled: true }, '選択してください'),
              snapshot.items.map(({ workspaceId, title }) =>
                h('option', { key: workspaceId, value: workspaceId }, title + ' · ' + identify(workspaceId))))),
            project ? h(Members, { key: JSON.stringify([id, project.sessionIds, snapshot.archivedSessionIds]),
              project, close, selected: target.sessionId,
              global: snapshot.pinnedSessionIds, archived: snapshot.archivedSessionIds })
              : h('p', { role: 'status' }, '対象のワークスペースがありません。'));
        }
        function Trigger({ wide }) {
          const [target, setTarget] = React.useState(null);
          React.useLayoutEffect(() => {
            show = setTarget;
            return () => { show = undefined; };
          }, []);
          return h(React.Fragment, null,
            button(wide ? dialogName : 'ピン', () => setTarget({ workspaceId: projects.getSnapshot().items[0]?.workspaceId }),
              { 'aria-label': dialogName, title: dialogName,
                style: { lineHeight: '2rem', paddingInline: 6, borderRadius: 8, cursor: 'pointer', fontSize: 13 } }),
            target && h(Dialog, { target, close: () => setTarget(null) }));
        }

        ctx.remoteAccess.whenAccess(namespace + '/read', function* () {
          const name = 'sidebar.footer.action';
          yield ctx.slots.inject(name, () => ctx.slots.register({ name, id: 'tobkiri-project-pins', order: 89 }, Trigger));
          for (const target of ['workspace', 'session']) {
            yield ctx.contextMenus.register({
              id: 'tobkiri.project-pins.' + target, target, order: 150, observe: () => [projects],
              resolve: ({ workspaceId, sessionId }) => {
                const snapshot = projects.getSnapshot();
                if (sessionId && snapshot.archivedSessionIds.includes(sessionId)) return [];
                const matches = snapshot.items.filter(item => sessionId
                  ? item.sessionIds.includes(sessionId) : item.workspaceId === workspaceId);
                if (matches.length !== 1) return [];
                return [{ id: 'projectPins', label: dialogName + '…',
                  run: () => show?.({ workspaceId: matches[0].workspaceId, sessionId }) }];
              },
            });
          }
        });
        ctx.on('connection/reset', () => show?.(null));
      }
      return { inject: ['remote'], async apply(ctx) {
        if (!ctx.remote.$host.isLoopback) return;
        await ctx.remote.$mount(wire);
        ctx.inject(['remote', 'remote.tobkiriProjectPins', 'remoteAccess', 'workspaces', 'sessions', 'slots', 'contextMenus', 'uiWorkspace'], install);
      } };
    },
  });
})();
