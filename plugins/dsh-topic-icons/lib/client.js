// Lazy DSH client module: no DOM scraping, Session activation or remote assets.
window.__ModuleLoader__.load({
  id: 'dsh-tobkiri-topic-icons',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const entry = 'tobkiri-topic-icons';
    const assets = new Map([
      ['chat', ['会話', 'Chat', 'M4 4h16v12H9l-5 4zM8 9h8M8 12h5']],
      ['code', ['コード', 'Code', 'M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16']],
      ['document', ['文書', 'Document', 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6M9 17h5']],
      ['research', ['調査', 'Research', 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6']],
      ['design', ['デザイン', 'Design', 'M4 20l1-5L17 3l4 4L9 19zM14 6l4 4M5 15l4 4']],
      ['math', ['数学', 'Math', 'M19 7V4H6l7 8-7 8h13v-3']],
    ]);
    const english = () => /^en\b/i.test(document.documentElement.lang);
    const label = id => assets.get(id)[english() ? 1 : 0];
    const automatic = row => {
      const id = row?.projectionValues?.tobkiriTopicIcon;
      return assets.has(id) ? id : 'chat';
    };

    // Hash only a rendered row's stable ID, never a title or message.
    async function pinKey(sessionId) {
      const bytes = new TextEncoder().encode(entry + ':v1:' + sessionId);
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
    }

    function mount(ctx) {
      const list = ctx.sessions.list;
      const row = id => list.getSnapshot().byId[id];
      const watchRow = fn => list.subscribe(fn);
      const listeners = new Set();
      const watchPins = fn => { listeners.add(fn); return () => listeners.delete(fn); };
      const notify = () => { for (const fn of listeners) fn(); };
      // The form has one immutable snapshot per edit. Check the dictionary
      // once per snapshot, not once per rendered row and list update.
      const hasPins = new WeakMap();
      function nonempty(pins) {
        if (!hasPins.has(pins)) hasPins.set(pins, Object.keys(pins).length !== 0);
        return hasPins.get(pins);
      }
      let form;
      // Optional: an explicit pin uses DSH's local settings editor, not
      // origin-scoped storage (Desktop can choose a new port on restart).
      if (['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname) && crypto.subtle) {
        ctx.inject(['configForms'], scope => {
          scope.effect(() => {
            form = scope.configForms.get(entry);
            const off = form.subscribe(notify);
            notify();
            return () => { off(); form = undefined; notify(); };
          });
        });
      }

      function useTopic(sessionId, editing = false) {
        const auto = React.useSyncExternalStore(watchRow, () => {
          const current = row(sessionId);
          return current ? automatic(current) : undefined;
        });
        const settings = React.useSyncExternalStore(watchPins, () => form?.getSnapshot());
        const pins = settings?.status === 'ready' ? settings.value?.pins : undefined;
        const needed = !!pins && typeof pins === 'object' && (editing || nonempty(pins));
        const [pair, setPair] = React.useState();
        React.useEffect(() => {
          if (!needed) return;
          let active = true;
          pinKey(sessionId).then(key => { if (active) setPair({ sessionId, key }); }, () => {});
          return () => { active = false; };
        }, [sessionId, needed]);
        const key = pair?.sessionId === sessionId ? pair.key : undefined;
        const pinned = key && assets.has(pins?.[key]) ? pins[key] : undefined;
        return { auto, settings, key, pinned, id: pinned ?? auto ?? 'chat' };
      }

      function Icon({ sessionId }) {
        const { id } = useTopic(sessionId);
        return h('svg', {
          'aria-hidden': true, focusable: 'false', width: 16, height: 16,
          viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8,
          strokeLinecap: 'round', strokeLinejoin: 'round', style: { pointerEvents: 'none' },
        }, h('path', { d: assets.get(id)[2] }));
      }

      function Topic({ sessionId }) {
        const { id } = useTopic(sessionId);
        return h('div', null, (english() ? 'Topic: ' : '話題：') + label(id));
      }

      function Toggle({ sessionId, useMenuOpenState }) {
        const [, setOpen] = useMenuOpenState();
        const { auto, settings, key, pinned, id } = useTopic(sessionId, true);
        const [pending, setPending] = React.useState(false);
        const [failed, setFailed] = React.useState(false);
        if (!auto || !key || settings?.status !== 'ready' || !settings.writable ||
            !Number.isSafeInteger(settings.revision)) return null;
        const action = english()
          ? (pinned ? 'Reset topic to automatic' : 'Pin topic icon: ' + label(id))
          : (pinned ? '話題アイコンを自動に戻す' : '「' + label(id) + '」アイコンを固定');
        const save = async () => {
          if (pending) return;
          setPending(true);
          const path = ['pins', key];
          const op = pinned ? { op: 'unset', path } : { op: 'set', path, value: id };
          try {
            const live = row(sessionId);
            if (live && (pinned || automatic(live) === id) && form?.getSnapshot() === settings &&
                await form.mutate([op], settings.revision)) {
              setOpen(false);
              return;
            }
          } catch { /* read-only, disconnected or disposed: do not claim success */ }
          setPending(false);
          setFailed(true);
        };
        return h('button', { type: 'button', role: 'menuitem', disabled: pending, onClick: save },
          failed ? (english() ? 'Not saved. Retry: ' : '未保存。再試行：') + action : action);
      }

      for (const [name, Component] of [
        ['sidebar.session.row.trailing', Icon],
        ['sidebar.session.row.hover', Topic],
        ['sidebar.workspaces.session.menu.item', Toggle],
      ]) {
        ctx.slots.inject(name, () => ctx.slots.register({ name, id: entry, order: 60 }, Component));
      }
    }
    // Missing optional Web services must not prevent shell boot.
    return { inject: [], apply(ctx) { ctx.inject(['slots', 'sessions'], mount); } };
  },
});
