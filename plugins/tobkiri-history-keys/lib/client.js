// Progressive enhancement of the existing DSH Web rows. No history or query reads.
window.__ModuleLoader__.load({
  id: 'tobkiri-history-keys',
  factory(require) {
    const React = require('react');
    const workspace = '[data-slot="sidebar.workspaces"][data-plugin="@deepseek-ai/dsh-client-ui-workspace"]';
    const area = '[data-sidebar-list-area]';
    const item = '[role="treeitem"]';
    const mark = 'data-tobkiri-history';
    const fields = [mark, 'tabindex', 'aria-level', 'aria-posinset', 'aria-setsize'];

    // DSH's section contains a Workspace header, an optional group of nested
    // sections, and the Workspace's own Sessions as siblings. HoverCard may
    // wrap the header in a span. Never infer ancestry from names or indent.
    function structure(host) {
      const tree = host?.querySelector(area + ' [role="tree"]');
      if (!tree || tree.closest('[data-slot]') !== host) return [];
      const rows = [];
      const groups = new Map();
      const roots = [];
      for (const node of tree.querySelectorAll(item)) {
        if (node.closest('[data-slot]') !== host || node.closest('[role="tree"]') !== tree) continue;
        const hidden = node.closest('[inert],[hidden],[aria-hidden="true"]');
        if (hidden && tree.contains(hidden)) continue;
        const key = node.dataset.rowKey;
        let kind;
        if (key?.startsWith('workspace:') && node.hasAttribute('aria-expanded')) kind = 'workspace';
        else if (key?.startsWith('session:') && node.hasAttribute('aria-selected')) kind = 'session';
        else if (!key && node.parentElement === tree && node.hasAttribute('aria-selected') &&
          host.querySelector('[data-sidebar-workspace-header] input[tabindex="0"]')) kind = 'result';
        else return []; // Unknown renderer: leave its keyboard model alone.

        let section = node.parentElement;
        while (section !== tree && !groups.has(section)) section = section.parentElement;
        const parent = groups.get(section);
        const siblings = parent?.children ?? roots;
        const row = { node, kind, parent, siblings, level: (parent?.level ?? 0) + 1,
          position: siblings.length + 1, children: [] };
        siblings.push(row);
        rows.push(row);
        if (kind === 'workspace') {
          const holder = node.parentElement;
          const block = holder.tagName === 'SPAN' ? holder.parentElement : holder;
          if (block === tree || !tree.contains(block) || groups.has(block)) return [];
          groups.set(block, row);
        }
      }
      return rows;
    }

    function attach(sidebar, prefix) {
      let serial = 0;
      let rows = [];
      let cursor;
      let lastSession;
      let lastBrowseKey;
      const saved = new Map();
      // Focusing a native child control must not move the row Tab stop.
      const activeRow = () => rows.find(row => row.node === document.activeElement);
      function remember(row) {
        const node = row.node;
        const before = fields.map(f => [f, node.getAttribute(f)]);
        // Only the Workspace label, not both newly visible action labels,
        // should form the header's name. Retain DSH's status text on Sessions.
        let label;
        if (row.kind === 'workspace' && !node.hasAttribute('aria-label') && !node.hasAttribute('aria-labelledby')) {
          const title = node.querySelector(':scope > span > span:only-child:not(:has(*))');
          if (title && !title.id) {
            label = title;
            label.id = prefix + '-' + (++serial);
            node.setAttribute('aria-labelledby', label.id);
          }
        }
        saved.set(node, { before, label });
      }
      function set(node, name, value) {
        if (node.getAttribute(name) === String(value)) return;
        node.setAttribute(name, String(value));
      }
      function restore(node) {
        const { before, label } = saved.get(node);
        if (label && node.getAttribute('aria-labelledby') === label.id) {
          node.removeAttribute('aria-labelledby');
          label.removeAttribute('id');
        }
        for (const [name, original] of before) {
          if (original === null) node.removeAttribute(name);
          else node.setAttribute(name, original);
        }
        saved.delete(node);
      }
      function choose(row) {
        if (cursor && cursor !== row?.node && saved.has(cursor)) set(cursor, 'tabindex', -1);
        cursor = row?.node;
        if (!cursor) return;
        set(cursor, 'tabindex', 0);
        if (row.kind !== 'result') lastBrowseKey = cursor.dataset.rowKey;
      }
      function sync() {
        const fresh = structure(sidebar.querySelector(workspace));
        const live = new Set(fresh.map(r => r.node));
        for (const node of saved.keys()) if (!live.has(node)) restore(node);
        rows = fresh;
        const selected = rows.find(r => r.node.getAttribute('aria-selected') === 'true');
        const inSearch = rows[0]?.kind === 'result';
        const changed = !inSearch && selected && selected.node.dataset.rowKey !== lastSession;
        if (changed) lastSession = selected.node.dataset.rowKey;
        // Retain focus by the renderer's row identity, not by its text. Search
        // results are keyed React nodes; after opening a result DSH reveals
        // and selects the real Session. Its composer keeps native autofocus.
        const next = activeRow() ?? (changed ? selected : undefined)
          ?? rows.find(r => r.node === cursor)
          ?? rows.find(r => lastBrowseKey && r.node.dataset.rowKey === lastBrowseKey)
          ?? selected ?? rows[0];
        for (const row of rows) {
          const node = row.node;
          if (!saved.has(node)) remember(row);
          set(node, mark, row.kind);
          set(node, 'aria-level', row.level);
          set(node, 'aria-posinset', row.position);
          set(node, 'aria-setsize', row.siblings.length);
          set(node, 'tabindex', row === next ? 0 : -1);
        }
        choose(next);
      }
      function focus(event) {
        if (!event.target.closest('[' + mark + ']')) return;
        const row = activeRow();
        if (row) choose(row);
      }
      function keydown(e) {
        if (!saved.has(e.target) || e.defaultPrevented || e.isComposing || e.keyCode === 229 ||
            e.shiftKey || e.altKey || e.ctrlKey || e.metaKey ||
            e.target !== document.activeElement || e.target.isContentEditable) return;
        // Exact row only: an input, menu, nested action or any other widget
        // must never dispatch the row's shortcut.
        const i = rows.findIndex(row => row.node === e.target);
        if (i < 0) return;
        const row = rows[i];
        const folder = row.kind === 'workspace';
        const expanded = row.node.getAttribute('aria-expanded') === 'true';
        let target;
        let activate = false;
        switch (e.key) {
          case 'ArrowUp': target = rows[i - 1]; break;
          case 'ArrowDown': target = rows[i + 1]; break;
          case 'Home': target = rows[0]; break;
          case 'End': target = rows.at(-1); break;
          case 'ArrowLeft':
            if (folder && expanded) activate = true;
            else target = row.parent;
            break;
          case 'ArrowRight':
            if (folder && !expanded) activate = true;
            else target = row.children[0];
            break;
          case 'Enter':
          case ' ':
            if (row.kind === 'session') return; // DSH already handles these.
            activate = true;
            break;
          default: return;
        }
        e.preventDefault();
        if (activate && !e.repeat) {
          if (row.kind === 'result') lastBrowseKey = undefined;
          row.node.click();
        }
        else if (target) target.node.focus();
      }
      const observer = new MutationObserver(records => {
        for (const record of records) {
          if (record.type === 'attributes' ? saved.has(record.target)
            : [...record.addedNodes, ...record.removedNodes].some(node =>
              node.nodeType === 1 && (node.matches(item + ',' + area) || node.querySelector(item + ',' + area)))) {
            sync();
            break;
          }
        }
      });
      observer.observe(sidebar, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected'] });
      sidebar.addEventListener('focusin', focus);
      sidebar.addEventListener('keydown', keydown);
      sync();
      return () => {
        observer.disconnect();
        sidebar.removeEventListener('focusin', focus);
        sidebar.removeEventListener('keydown', keydown);
        for (const node of saved.keys()) restore(node);
      };
    }

    const css = `
      [data-sidebar-list-area] [data-tobkiri-history]:focus-visible {
        outline: 2px solid var(--dsw-alias-label-primary,currentColor);
        outline-offset: -2px;
      }
      html[data-input-modality="keyboard"] [data-tobkiri-history="workspace"]:focus-within > span:has([data-context-menu-trigger]),
      html[data-input-modality="keyboard"] [data-tobkiri-history="result"]:focus-within > span > span:has(>button) {
        display:inline-flex;
      }
    `;
    function Keyboard({ wide }) {
      const anchor = React.useRef(null);
      const prefix = React.useId();
      React.useLayoutEffect(() => {
        const sidebar = anchor.current?.closest('[data-slot="sidebar"]');
        if (wide && sidebar) return attach(sidebar, prefix);
      }, [wide, prefix]);
      return React.createElement('style', { ref: anchor }, css);
    }
    function apply(ctx) {
      ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
        name: 'sidebar.footer.action', id: 'tobkiri-history-keys',
      }, Keyboard));
    }
    return { inject: ['slots'], apply };
  },
});
