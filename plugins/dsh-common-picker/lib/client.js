// Same lazy CJS registration as dsh-desktop-signal. Only the slot launchers
// use the shell's React. The native modal is shared by all three entry points.
window.__ModuleLoader__.load({
  id: 'dsh-tobkiri-common-picker',
  factory(require) {
    const React = require('react');
    const LIMIT = 25, MAX_ROWS = 500, MAX_IDS = 32;
    const key = /^[a-z][a-z0-9._-]{0,63}$/;
    const fail = () => { throw new Error('Invalid picker contract'); };
    function text(value, limit) {
      if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\x00-\x1f\x7f]/.test(value)) fail();
      return value;
    }
    function rows(items, max) {
      if (!Array.isArray(items) || items.length > max) fail();
      const result = new Map();
      for (const item of items) {
        const id = text(item.id, 256);
        if (result.has(id)) fail();
        result.set(id, Object.freeze({
          id, label: text(item.label, 160),
          disabledReason: item.disabledReason == null ? null : text(item.disabledReason, 160),
        }));
      }
      return result;
    }

    // Definitions are data. Resolve each one against *its contributor's*
    // registries once, not a global namespace writable by other plugins.
    function bind(definition, ports) {
      const fields = ['id', 'label', 'source', 'action', 'mode', 'command', 'surfaces'];
      if (Object.keys(definition).some(k => !fields.includes(k))) fail();
      const { id, label, source, action, mode, command, surfaces } = definition;
      for (const name of [id, source, action]) if (!key.test(text(name, 64))) fail();
      text(label, 80);
      if (!['single', 'multiple'].includes(mode) ||
          (command !== undefined && !/^tb-[a-z0-9-]{1,48}$/.test(text(command, 51))) ||
          !Array.isArray(surfaces) || (!command && !surfaces.length) ||
          new Set(surfaces).size !== surfaces.length ||
          surfaces.some(s => !['settings', 'composer'].includes(s))) fail();
      const catalog = ports.sources.get(source);
      const handler = ports.actions.get(action);
      if (!catalog || !handler || handler.source !== source || handler.mode !== mode || handler.type !== catalog.type ||
          !key.test(text(catalog.type, 64))) fail();
      const type = catalog.type;
      if (![catalog.search, catalog.resolve, handler.allowed, handler.commit].every(f => typeof f === 'function')) fail();
      const search = catalog.search.bind(catalog), resolve = catalog.resolve.bind(catalog);
      const allowed = handler.allowed.bind(handler), commit = handler.commit.bind(handler);
      const available = target => {
        try { return allowed(target) === true; } catch { return false; }
      };

      function start(target, previous, render, finish) {
        const saved = rows(previous, MAX_IDS);
        let selected = new Map(saved), visible = new Map(), seen = new Set();
        let query = '', next = null, task, closed = false;
        let phase = 'ready', message = '';
        const update = () => render({
          phase, message, more: next !== null, items: [...visible.values()],
          selected: [...selected.values()],
        });
        function begin(state) {
          task?.abort();
          task = new AbortController();
          phase = state;
          message = '';
          update();
          return task.signal;
        }
        function close(value) {
          if (closed) return;
          closed = true;
          task?.abort();
          finish(value, [...selected.values()]);
        }
        async function load(input, append = false) {
          if (closed || phase === 'saving' || (append && (phase !== 'ready' || next === null))) return;
          if (!append) {
            query = input.slice(0, 120);
            visible = new Map();
            next = null;
            seen = new Set();
          }
          const cursor = next;
          const signal = begin('loading');
          try {
            if (!available(target)) fail();
            const page = await search({ target, query, cursor, limit: LIMIT, signal });
            if (signal.aborted) return;
            if (!available(target)) fail();
            const incoming = rows(page.items, LIMIT);
            const more = page.next == null ? null : text(page.next, 256);
            if ((more && (seen.has(more) || !incoming.size)) || visible.size + incoming.size > MAX_ROWS) fail();
            for (const id of incoming.keys()) if (visible.has(id)) fail();
            for (const [id, item] of incoming) visible.set(id, item);
            if (more) seen.add(more);
            next = visible.size === MAX_ROWS ? null : more;
            if (more && !next) message = '候補が多いため、検索で絞り込んでください。';
            phase = 'ready';
          } catch {
            if (signal.aborted) return;
            phase = 'error';
            message = '候補を取得できません。再試行するか、キャンセルしてください。';
          }
          update();
        }
        function toggle(id) {
          const item = visible.get(id);
          if (closed || phase !== 'ready' || !item || item.disabledReason) return;
          message = '';
          if (mode === 'single') selected.clear();
          if (selected.has(id)) selected.delete(id);
          else if (selected.size < MAX_IDS) selected.set(id, item);
          else message = '選択できるのは ' + MAX_IDS + ' 件までです。';
          update();
        }
        async function submit() {
          if (closed || phase !== 'ready' || (mode === 'single' && selected.size !== 1)) return;
          const signal = begin('saving');
          try {
            if (!available(target)) fail();
            const ids = Object.freeze([...selected.keys()]);
            const current = rows(await resolve({ target, ids, signal }), MAX_IDS);
            if (signal.aborted) return;
            if (current.size !== ids.length || !available(target)) fail();
            const typed = ids.map(id => {
              const item = current.get(id);
              if (!item || item.disabledReason || item.label !== selected.get(id).label) fail();
              return Object.freeze({ type, id });
            });
            const value = Object.freeze(mode === 'single'
              ? { mode, value: typed[0] } : { mode, values: Object.freeze(typed) });
            // Do not expose option objects, a handler name or executable paths.
            if (await commit({ target, value, signal }) !== true) fail();
            if (!available(target)) fail();
            if (!signal.aborted) close(value);
          } catch {
            if (signal.aborted) return;
            selected = new Map(saved);
            phase = 'error';
            message = '確定できませんでした。前の選択に戻しました。再試行してください。';
            update();
          }
        }
        return {
          search: input => load(input), next: () => load(query, true),
          retry: () => load(query), toggle, submit, cancel: () => close(null),
          clear() {
            if (!closed && phase === 'ready') { selected.clear(); message = ''; update(); }
          },
        };
      }
      return Object.freeze({ id, label, mode, command, surfaces: [...surfaces], available, start });
    }

    function element(tag, value) {
      const node = document.createElement(tag);
      if (value !== undefined) node.textContent = value;
      return node;
    }

    function modal(binding, target, previous, complete, restoreComposer) {
      const anchor = document.activeElement;
      const dialog = element('dialog');
      dialog.setAttribute('aria-label', binding.label);
      Object.assign(dialog.style, { width: 'min(30rem, 90vw)', padding: '1rem',
        border: '1px solid GrayText', borderRadius: '1rem', overflowWrap: 'anywhere' });
      const multiple = binding.mode === 'multiple';
      const heading = element('h2', binding.label);
      const search = element('input');
      search.type = 'search';
      search.maxLength = 120;
      search.autocomplete = 'off';
      Object.assign(search.style, { display: 'block', width: '100%', padding: '.6em' });
      const label = element('label', '候補を検索');
      label.append(search);
      const status = element('p');
      status.setAttribute('role', 'status');
      const alert = element('p');
      alert.setAttribute('role', 'alert');
      const list = element('fieldset');
      Object.assign(list.style, { maxHeight: '36vh', overflow: 'auto', padding: '.4em', minWidth: '0' });
      const summary = element('p');
      const button = name => {
        const node = element('button', name);
        node.type = 'button';
        Object.assign(node.style, { minHeight: '2.5rem', marginInlineEnd: '.5rem', padding: '.5rem' });
        return node;
      };
      const more = button('さらに表示'), retry = button('再試行');
      const clear = button('選び直す'), cancel = button('キャンセル'), submit = button('確定');
      dialog.append(heading, label, status, alert, list, more, retry, summary, clear, cancel, submit);
      let controls = [];
      function render(view) {
        const focus = controls.findIndex(c => c === document.activeElement);
        const loading = view.phase === 'loading', saving = view.phase === 'saving';
        const ready = view.phase === 'ready';
        const selected = new Set(view.selected.map(item => item.id));
        search.readOnly = saving;
        clear.disabled = !ready || !selected.size;
        submit.disabled = !ready || (!multiple && !selected.size);
        more.hidden = !ready || !view.more;
        retry.hidden = view.phase !== 'error';
        list.setAttribute('aria-busy', String(loading));
        status.textContent = loading ? '読み込み中' : saving ? '確認中'
          : view.items.length + ' 件表示 / ' + selected.size + ' 件選択';
        alert.textContent = view.message;
        summary.textContent = '選択中: ' + (view.selected.map(item => item.label).join('、') || 'なし');
        const scroll = list.scrollTop;
        list.replaceChildren(element('legend', multiple ? '複数選択' : '一つ選択'));
        controls = view.items.map(item => {
          const row = element('label');
          Object.assign(row.style, { display: 'block', padding: '.6em .3em' });
          const input = element('input');
          input.type = multiple ? 'checkbox' : 'radio';
          input.name = 'picker-option';
          input.disabled = !ready || !!item.disabledReason;
          input.checked = selected.has(item.id);
          input.onchange = () => picker.toggle(item.id);
          row.append(input, ' ' + item.label + (item.disabledReason ? '（' + item.disabledReason + '）' : ''));
          list.append(row);
          return input;
        });
        list.scrollTop = scroll;
        if (focus >= 0 && ready) controls[focus]?.focus();
        if (view.phase === 'error') retry.focus();
      }
      const picker = binding.start(target, previous, render, (value, selected) => {
        dialog.close();
        dialog.remove();
        complete(value, selected);
        if (restoreComposer) restoreComposer();
        else if (anchor?.isConnected) anchor.focus();
      });
      dialog.oncancel = e => { e.preventDefault(); picker.cancel(); };
      dialog.onkeydown = e => {
        if (e.isComposing) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          picker.cancel();
        } else if (e.target === search || controls.includes(e.target)) {
          const enabled = controls.filter(c => !c.disabled);
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const i = enabled.indexOf(e.target);
            const next = e.key === 'ArrowDown' ? i + 1 : (i < 0 ? enabled.length : i) - 1;
            (enabled[next] ?? search).focus();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            (e.target === search ? enabled[0] : e.target)?.click();
          }
        }
        e.stopPropagation();
      };
      search.oninput = () => picker.search(search.value);
      more.onclick = () => { search.focus(); picker.next(); };
      retry.onclick = () => { search.focus(); picker.retry(); };
      clear.onclick = () => { picker.clear(); search.focus(); };
      cancel.onclick = picker.cancel;
      submit.onclick = picker.submit;
      document.body.append(dialog);
      dialog.showModal();
      search.focus();
      picker.search('');
      return picker;
    }

    function install(ctx) {
      const active = new Map();
      let dialog;
      function register(definition, ports) {
        const binding = bind(definition, ports);
        if (active.has(binding.id)) fail();
        const cleanups = [], memory = new Map(), listeners = new Set();
        const notify = () => listeners.forEach(listener => listener());
        const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
        const reset = () => {
          if (dialog?.binding === binding) dialog.picker.cancel();
          memory.clear();
          notify();
        };
        const dispose = () => {
          if (active.get(binding.id)?.dispose !== dispose) return;
          active.delete(binding.id);
          reset();
          for (const cleanup of cleanups.reverse()) cleanup?.();
        };
        active.set(binding.id, { dispose, reset });
        function open(target, fromCommand = false) {
          if (!binding.available(target) || active.get(binding.id)?.dispose !== dispose) return;
          dialog?.picker.cancel();
          // Slash actions borrow the exact retained editor. A bare DOM focus
          // can leave the selection outside its contenteditable after close.
          const owner = fromCommand && ctx.sessions.binding(target);
          const restore = owner && (() => {
            if (ctx.sessions.binding(target) !== owner ||
                !(ctx.sessions.list.getSnapshot().byId[target]?.retainedBy?.mainView > 0)) return;
            owner.ctx.get('conversation')?.input.for(owner.ctx).focus();
          });
          const picker = modal(binding, target, memory.get(target)?.items ?? [], (value, items) => {
            dialog = undefined;
            if (value) {
              memory.set(target, { value, items });
              notify();
            }
          }, restore);
          dialog = { picker, binding };
        }
        function Launcher({ target }) {
          const selection = React.useSyncExternalStore(subscribe, () => memory.get(target));
          const count = selection?.items.length ?? 0;
          const selected = selection?.items.map(item => item.label).join('、') || 'なし';
          const label = binding.label + '（' + count + '）';
          return React.createElement('button', {
            type: 'button', 'aria-haspopup': 'dialog', title: '選択中: ' + selected,
            style: { padding: '.3em .6em', borderRadius: '.5rem', border: '1px solid GrayText' },
            'aria-label': label + ' 選択中: ' + selected, onClick: () => open(target),
          }, label);
        }
        try {
          if (binding.command) {
            cleanups.push(ctx.commandUi.register({
              name: binding.command, label: () => binding.label,
              available: session => binding.available(session.sessionId),
              ui: { kind: 'action', run: session => open(session.sessionId, true) },
            }));
          }
          for (const place of binding.surfaces) {
            const name = place === 'settings' ? 'settings.general.item' : 'conversation.input.right';
            cleanups.push(ctx.slots.inject(name, () => ctx.slots.register({
              name, id: 'tobkiri-picker-' + binding.id, order: 70,
              inject: sessionId => ({ target: place === 'settings' ? null : sessionId }),
            }, Launcher)));
          }
        } catch (error) { dispose(); throw error; }
        return dispose;
      }
      ctx.reflect.provide('tobkiriPickers', { register });
      ctx.on('connection/reset', () => active.forEach(entry => entry.reset()));
      ctx.effect(() => () => active.forEach(entry => entry.dispose()));
      return register;
    }

    // Two local-only uses: a workspace reference and a temporary session list.
    // No workspace switching, prompt insertion, Host write or extra RPC.
    function references(ctx, register) {
      const allowed = target => {
        if (target === null) return true;
        return ctx.sessions.list.getSnapshot().byId[target]?.retainedBy?.mainView > 0;
      };
      function catalog(type, read) {
        return {
          type,
          async search({ query, cursor, limit }) {
            const start = Number(cursor ?? 0);
            const all = read().filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase()));
            return { items: all.slice(start, start + limit), next: start + limit < all.length ? String(start + limit) : null };
          },
          async resolve({ ids }) {
            const all = new Map(read().map(item => [item.id, item]));
            return ids.map(id => all.get(id)).filter(Boolean);
          },
        };
      }
      function workspaceState() {
        const state = ctx.workspaces.list.getSnapshot();
        if (state.phase !== 'ready' || state.state !== 'idle') fail();
        return state;
      }
      const title = (label, fallback) => (label || fallback).replace(/\s+/g, ' ').trim().slice(0, 160) || fallback;
      // Multiple unnamed sessions often have exactly the same cwd basename.
      // Disambiguate before paging, without exposing filesystem paths or IDs.
      const time = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'short', timeStyle: 'medium' });
      function distinguish(items) {
        const groups = new Map();
        for (const item of items) {
          if (!groups.has(item.label)) groups.set(item.label, []);
          groups.get(item.label).push(item);
        }
        const used = new Set(groups.keys());
        for (const group of groups.values()) {
          if (group.length === 1) continue;
          group.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.id.localeCompare(b.id));
          let index = 0;
          for (const item of group) {
            const stamp = item.updatedAt > 0 && item.updatedAt <= 8.64e15 ? time.format(item.updatedAt) + ' ' : '';
            const original = item.label;
            do {
              const suffix = '（' + stamp + '#' + (++index) + '）';
              item.label = original.slice(0, 160 - suffix.length) + suffix;
            } while (used.has(item.label));
            used.add(item.label);
          }
        }
        return items;
      }
      const sources = new Map([
        ['local.workspaces', catalog('workspace', () => distinguish(workspaceState().items.map(item => ({
          id: item.workspaceId, label: title(item.title, 'ワークスペース'),
        }))))],
        ['local.sessions', catalog('session', () => {
          const sessions = ctx.sessions.list.getSnapshot();
          if (sessions.phase !== 'ready') fail();
          const archived = new Set(workspaceState().archivedSessionIds);
          const known = [], unknown = [];
          for (const id of sessions.ids) {
            const s = sessions.byId[id];
            if (!s || s.blank || s.origin === 'subagent' || archived.has(id)) continue;
            // The official list uses blank=false on a cold projection miss.
            // Never fetch history here. Only positive nonblank metadata may commit.
            const blank = s.projectionValues?.sessionListMetadata?.blank;
            if (blank === true) continue;
            const item = { id, label: title(s.displayTitle, '無題の会話'), updatedAt: s.updatedAt };
            if (blank === false) known.push(item);
            else unknown.push({ ...item, disabledReason: '内容未確認。会話を開いてから再検索してください' });
          }
          return distinguish(known.concat(unknown));
        })],
      ]);
      // Only acknowledge a local selection. The common launcher retains it
      // by target after success, and drops it on connection reset or unload.
      const acknowledge = ({ target, signal }) => !signal.aborted && allowed(target);
      const actions = new Map([
        ['keep.workspace', { source: 'local.workspaces', type: 'workspace', mode: 'single', allowed, commit: acknowledge }],
        ['keep.sessions', { source: 'local.sessions', type: 'session', mode: 'multiple', allowed, commit: acknowledge }],
      ]);
      const definitions = [
        { id: 'workspace-ref', label: '参照ワークスペース', mode: 'single', command: 'tb-space',
          source: 'local.workspaces', action: 'keep.workspace', surfaces: ['settings'] },
        { id: 'session-list', label: '会話リスト', mode: 'multiple', command: 'tb-threads',
          source: 'local.sessions', action: 'keep.sessions', surfaces: ['composer', 'settings'] },
      ];
      const unload = [];
      try { for (const def of definitions) unload.push(register(def, { sources, actions })); }
      catch (error) { unload.forEach(stop => stop()); throw error; }
      return () => unload.forEach(stop => stop());
    }

    function apply(ctx) {
      // Optional client services should never hold up an unrelated DSH boot.
      ctx.inject(['slots', 'commandUi', 'sessions'], scope => {
        const register = install(scope);
        scope.inject(['workspaces'], child => {
          child.effect(() => references(child, register));
        });
      });
    }
    return { inject: [], apply, bind };
  },
});
