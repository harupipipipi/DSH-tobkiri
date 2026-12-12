// Read-only task navigation. The only mutations are DSH's explicit reading marks.
window.__ModuleLoader__.load({
  id: 'dsh-tobkiri-waiting-inbox',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'tobkiri-waiting-inbox';
    const types = new Map([
      ['approval', '承認待ち'], ['question', '回答待ち'], ['plan-review', '計画の確認待ち'],
    ]);
    const filters = [
      ['all', 'すべて'], ['wait', '判断待ち'], ['failed', '失敗'], ['ended', '終了未読'], ['later', '後で見る'],
    ];
    const actions = ['session/list', 'session/control', 'session/follow', 'session/events', 'sessionStatus/follow'];
    const markAction = 'sessionStatus/mark';

    // completionUnread alone conflates a new turn with a manual mark. Keep
    // just the evidence needed to distinguish them while this page is open.
    function evidence(r) {
      if (typeof r?.sessionId !== 'string' || !r.sessionId ||
          !Number.isSafeInteger(r.completedTurn) || !Number.isSafeInteger(r.readTurn) ||
          r.readTurn < 0 || r.readTurn > r.completedTurn ||
          typeof r.manualUnread !== 'boolean' || typeof r.failed !== 'boolean' ||
          (r.failed && !r.completedTurn)) throw new Error('Invalid reading evidence');
      return { turn: r.completedTurn, unread: r.completedTurn > r.readTurn,
        failed: r.failed, later: r.manualUnread };
    }

    function classify(id, summary, status, record, childRunning) {
      if (!status || typeof status.running !== 'boolean' || status.running !== summary.running ||
          typeof status.completionUnread !== 'boolean' || typeof status.completionFailed !== 'boolean') return;
      const pending = status.pendingInteraction;
      if (pending !== undefined && (pending?.sessionId !== id || !types.has(pending.kind))) return;
      const waiting = types.get(pending?.kind);
      const unread = status.completionUnread;
      // The row, not the raw Host feed, decides whether a reminder is visible.
      // Suppress transient mismatches between the two subscriptions.
      if (unread && (!(record?.later || record?.unread) || record.failed !== status.completionFailed)) return;
      if (!unread && (status.completionFailed || record?.later)) return;
      const later = unread && record.later;
      const running = status.running || childRunning;
      const ended = !waiting && !running && unread && record.unread;
      const kind = waiting ? 'wait' : ended ? (record.failed ? 'failed' : 'ended') : later ? 'later' : null;
      if (!kind) return;
      const label = waiting || (ended ? (record.failed ? '失敗・未読' : '終了・未読')
        : running ? '実行中' : record.failed ? '前回は失敗' : '手動の未読');
      return { id, kind, label, unread, later, turn: record?.turn ?? 0 };
    }

    // No retain(), history lookup, or access to request text, payload or answer methods.
    function project(ctx, records, observe = () => {}) {
      const list = ctx.sessions.list.getSnapshot();
      const workspaces = ctx.workspaces.list.getSnapshot();
      const table = ctx.uiSession.sessionStatus;
      if (workspaces.state === 'error') return { phase: 'error', rows: [] };
      if (!records || !table.readingReady.getSnapshot() || list.phase !== 'ready' ||
          workspaces.phase !== 'ready' || workspaces.state !== 'idle') return { phase: 'sync', rows: [] };
      const statuses = table.getSnapshot();
      const archived = new Set(workspaces.archivedSessionIds);
      const rows = [];
      for (const id of new Set(list.ids)) {
        const summary = list.byId[id];
        if (!id || summary?.id !== id || summary.blank !== false || archived.has(id) ||
            summary.origin === 'subagent' || summary.formatStatus === 'migration-required') continue;
        const status = statuses.get(id);
        if (status?.pendingInteraction === undefined && !status?.completionUnread) continue;
        const allowed = action => {
          const source = ctx.remoteAccess.source('session', id, action);
          observe(source);
          return source.getSnapshot() === true;
        };
        if (!actions.every(allowed)) continue;
        // Match the workspace row's precedence: an active child masks an old reminder.
        const children = list.projectionsBySession?.[id]?.values?.subagentCatalog;
        const active = children?.some(c => (statuses.get(c.id)?.running ?? list.byId[c.id]?.running) === true) ?? false;
        const row = classify(id, summary, status, records.get(id), active);
        if (row) rows.push({ ...row, title: summary.title?.trim() || '無題の会話',
          updated: summary.updatedAt, writable: allowed(markAction) });
      }
      const order = { wait: 0, failed: 1, ended: 2, later: 3 };
      rows.sort((a, b) => order[a.kind] - order[b.kind] || b.updated - a.updated || a.id.localeCompare(b.id));
      return { phase: 'ready', rows };
    }

    function matches(row, type) {
      return type === 'all' || row.kind === type || (type === 'later' && row.later);
    }

    // One view, one short-lived subscription. Never resurrect a row from an
    // earlier generation or consume a late write reply as a new baseline.
    function watch(ctx, publish) {
      const { RemoteSnapshotStream } = require('@deepseek-ai/dsh-api-gateway/client');
      const table = ctx.uiSession.sessionStatus;
      const watched = new Map();
      let records, disposed = false, failed = false;
      function refresh() {
        if (disposed || failed) return;
        const sources = new Set([ctx.sessions.list, ctx.workspaces.list, table, table.readingReady]);
        const next = project(ctx, records, source => sources.add(source));
        for (const [source, off] of watched) {
          if (!sources.has(source)) { off(); watched.delete(source); }
        }
        for (const source of sources) {
          if (!watched.has(source)) watched.set(source, source.subscribe(refresh));
        }
        publish(next);
      }
      function unavailable() {
        if (disposed) return;
        failed = true;
        records = undefined;
        publish({ phase: 'error', rows: [] });
      }
      const stream = ctx.remote.$stream({
        name: 'Tobkiri inbox reading evidence',
        open: signal => ctx.remote.sessionStatus.follow(signal),
        carrierFailed() { records = undefined; refresh(); },
        ended: () => Object.assign(new Error('Reading stream ended'), { code: 'gateway/carrier-lost' }),
      });
      const control = new RemoteSnapshotStream(stream, {
        name: 'Tobkiri inbox reading evidence',
        isSnapshot: frame => frame.type === 'baseline',
        replace(frame) {
          const next = new Map();
          for (const r of frame.items) next.set(r.sessionId, evidence(r));
          records = next;
          refresh();
        },
        update(frame) {
          if (frame.type !== 'changed' || !records) throw new Error('Unexpected reading update');
          records.set(frame.state.sessionId, evidence(frame.state));
          refresh();
        },
        failed: unavailable,
      });
      refresh();
      control.start();
      return {
        async act(row, action) {
          if (disposed || failed) return false;
          // Recheck membership and grants even if the last React paint is stale.
          const current = project(ctx, records).rows.find(item => item.id === row.id);
          if (!current || current.kind !== row.kind || current.turn !== row.turn ||
              current.label !== row.label || current.later !== row.later || current.unread !== row.unread) return false;
          if (action === 'open') {
            ctx.uiWorkspace.openSession(row.id);
            return true;
          }
          if (!current.writable) return false;
          // Bound the mark to this row's observed turn, not a newer unseen turn.
          const mark = action === 'read' && current.unread ? { type: 'read', throughTurn: row.turn }
            : action === 'later' && !current.later ? { type: 'unread' } : null;
          if (!mark) return false;
          const result = await ctx.remote.sessionStatus.mark(row.id, mark);
          return result.ok === true;
        },
        dispose() {
          disposed = true;
          records = undefined;
          for (const off of watched.values()) off();
          watched.clear();
          void control.dispose();
        },
      };
    }

    const css = '.ti48{width:100%;height:100%;min-height:0;overflow:auto;font:14px/1.6 system-ui,sans-serif;' +
      'background:var(--dsw-alias-bg-base,Canvas);color:var(--dsw-alias-label-primary,CanvasText);' +
      '--stroke:color-mix(in srgb,currentColor 17%,transparent);--hint:color-mix(in srgb,currentColor 73%,transparent)}' +
      '.ti48 *{box-sizing:border-box}.ti48 .content{max-width:920px;margin:auto;padding:24px clamp(16px,4vw,48px) 48px}' +
      '.ti48 h1{margin:0;font-size:23px;padding-inline-start:var(--dsh-frame-leading-clearance,0);line-height:1.7}' +
      '.ti48 p{margin:5px 0;color:var(--hint)}.ti48 .bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}' +
      '.ti48 :is(button,input){font:inherit;color:inherit;background:none;border:1px solid var(--stroke);padding:7px 11px;' +
      'border-radius:10px;min-width:0;max-width:100%}.ti48 button{cursor:pointer}.ti48 input{flex:1 1 150px}' +
      '.ti48 :focus-visible{outline:2px solid #4683ee;outline-offset:2px}.ti48 button:disabled{cursor:wait;opacity:.55}' +
      '.ti48 button[aria-pressed=true]{color:white;background:#245ac1;border-color:transparent}' +
      '.ti48 button:enabled:not([aria-pressed=true]):hover{background:color-mix(in srgb,#478ae0 12%,transparent)}' +
      '.ti48 .summary{margin:22px 0 12px}.ti48 .count{margin-inline-start:9px;font-variant-numeric:tabular-nums}' +
      '.ti48 ul{list-style:none;margin:10px 0;padding:0}.ti48 li{display:flex;align-items:center;gap:8px;flex-wrap:wrap;' +
      'border-top:1px solid var(--stroke);padding:13px 0}.ti48 .go{display:flex;flex:1 1 290px;align-items:center;' +
      'gap:12px;text-align:start;border:none;padding-inline:6px}.ti48 .info{flex:1;min-width:0;overflow-wrap:anywhere}' +
      '.ti48 .name{display:block;font-size:16px;font-weight:600}.ti48 .meta{display:flex;flex-wrap:wrap;align-items:center;' +
      'gap:6px;margin-top:6px;font-size:12px;color:var(--hint)}.ti48 .tag{border-radius:6px;padding:1px 7px;' +
      'color:var(--dsw-alias-label-primary,CanvasText);background:color-mix(in srgb,#5489ff 17%,transparent)}' +
      '.ti48 .failed{background:color-mix(in srgb,#eb5368 20%,transparent)}.ti48 .wait{background:color-mix(in srgb,#efa324 23%,transparent)}' +
      '.ti48 .later{background:color-mix(in srgb,currentColor 9%,transparent)}.ti48 .marks{margin-inline-start:auto}' +
      '.ti48 .empty{padding:28px 0}.ti48 [role=alert]{border-inline-start:3px solid #d97706;padding-inline:10px}';

    function Icon({ size }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true,
        stroke: 'currentColor', strokeWidth: 1.75, fill: 'none', strokeLinejoin: 'round', strokeLinecap: 'round' },
      h('path', { d: 'M3 13l3-9h12l3 9v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM3 13h5l2 3h4l2-3h5M12 7v2m0 2v.1' }));
    }

    function mount(ctx) {
      function Inbox() {
        const [view, setView] = React.useState({ phase: 'sync', rows: [] });
        const [filter, setFilter] = React.useState('all');
        const [query, setQuery] = React.useState('');
        const [notice, tell] = React.useState('');
        const [retry, restart] = React.useReducer(n => n + 1, 0);
        const [busy, setBusy] = React.useState('');
        const ref = React.useRef();
        React.useEffect(() => {
          const current = watch(ctx, setView);
          ref.current = current;
          return () => { ref.current = null; current.dispose(); };
        }, [retry]);
        async function act(row, action) {
          const controller = ref.current;
          if (!controller || busy) return;
          setBusy(row.id); tell('');
          let ok;
          try { ok = await controller.act(row, action); }
          catch { ok = false; }
          if (ref.current !== controller) return;
          setBusy('');
          if (!ok) tell('操作できませんでした。状態と権限を確認して、もう一度お試しください。');
        }
        const term = query.trim().normalize('NFKC').toLowerCase();
        const items = view.rows.filter(r => r.title.normalize('NFKC').toLowerCase().includes(term));
        const shown = items.filter(r => matches(r, filter));
        function row(r, index) {
          const description = NS + '-state-' + index;
          const button = (label, action) => h('button', {
            type: 'button', disabled: !!busy, onClick: () => void act(r, action),
            'aria-label': r.title + ' を' + label,
          }, label);
          return h('li', { key: r.id },
            h('button', { type: 'button', className: 'go', disabled: !!busy, onClick: () => void act(r, 'open'),
              'aria-label': r.title + ' を開く', 'aria-describedby': description },
            h('span', { className: 'info' },
              h('bdi', { className: 'name' }, r.title),
              h('span', { id: description, className: 'meta' },
                h('span', { className: 'tag ' + r.kind }, r.label),
                r.later && h('span', { className: 'tag later' }, '後で見る'),
                Number.isFinite(r.updated) && h('span', null, '会話更新 ' + new Date(r.updated).toLocaleString('ja-JP')))),
            h('span', { 'aria-hidden': true }, '↗')),
            r.writable && h('div', { className: 'bar marks' },
              !r.later && button('後で見る', 'later'),
              r.unread && button('既読にする', 'read')));
        }
        return h('section', { className: 'ti48', 'aria-label': '対応待ち' },
          h('style', null, css),
          h('div', { className: 'content' },
            h('div', { className: 'bar', style: { justifyContent: 'space-between' } },
              h('h1', null, '対応待ち'),
              h('button', { onClick: () => ctx.layout.selectPanel(null) }, '会話に戻る')),
            h('p', null, '終了にはキャンセルも含みます。既読にしても承認・回答・作業の結果は変わりません。'),
            h('p', null, '「後で見る」は DSH の手動未読です。会話を開くか既読にすると解除されます。'),
            notice && h('p', { role: 'alert' }, notice),
            view.phase === 'ready' ? h(React.Fragment, null,
              h('div', { className: 'bar summary' },
                filters.map(([key, title]) => h('button', {
                  key, type: 'button', 'aria-pressed': filter === key, onClick: () => setFilter(key),
                }, title, h('span', { className: 'count' }, items.filter(r => matches(r, key)).length))),
                h('input', { type: 'search', value: query, 'aria-label': '会話名で検索', placeholder: '会話名で検索',
                  onChange: e => setQuery(e.target.value) })),
              h('p', { role: 'status' }, shown.length ? '表示中：' + shown.length + ' 件'
                : view.rows.length ? '条件に合う会話はありません。' : '現在、確認できる対象はありません。'),
              h('ul', null, shown.map(row)))
              : h('div', { className: 'empty', role: 'status' }, view.phase === 'error'
                ? '状態を取得できません。' : '会話・既読状態の同期を待っています。', ' ',
              h('button', { onClick: () => { tell(''); setBusy(''); restart(); } }, '一覧を再取得'),
              h('p', null, '同期できない場合は、ページを再読み込みしてください。')),
            h('p', null, '既読・手動未読は標準の履歴と共通です。ホストを再起動するとリセットされます。')));
      }

      ctx.remoteAccess.whenAccess('sessionStatus/follow', function* () {
        yield ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: NS }, Inbox));
        yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: NS, order: 14, label: () => '対応待ち',
        }, Icon));
      });
    }
    return {
      inject: ['slots', 'sessions', 'workspaces', 'uiWorkspace', 'uiSession', 'uiSession.sessionStatus',
        'layout', 'remote', 'remote.sessionStatus', 'remoteAccess'],
      apply: mount,
      inbox: { watch, matches, evidence },
    };
  },
});
