window.__ModuleLoader__.load({
  id: 'dsh-tobkiri-work-glance',
  factory(require) {
    const React = require('react'), h = React.createElement;
    const ended = new Map([
      ['completed', 'ターン終了'], ['aborted', '中止'], ['blocked', 'ブロック'],
      ['error', 'エラー終了'], ['max-tokens', '上限で終了'], ['interrupted', '中断'], ['forked', '分岐で終了'],
    ]);
    const waiting = new Map([
      ['question', '回答待ち'], ['plan-review', '計画の確認待ち'], ['approval', '承認待ち'],
    ]);
    const slot = 'conversation.session.header.utilities';
    const noTarget = '対象の作業を確認できません';
    const unavailable = '小窓を開けません。ブラウザーのポップアップ設定、表示サイズを確認してください。';

    // Observe the already-open main binding. No retain, history RPC, transcript
    // projection, or access to message content, paths or interaction payloads.
    function timeline(source) {
      let current, revision;
      const clear = () => { current = undefined; };
      return () => {
        const snap = source.getSnapshot();
        if (!Number.isSafeInteger(snap?.revision) || snap.revision < 0 ||
            (revision !== undefined && snap.revision < revision)) return clear();
        if (snap.revision === revision) return current;
        const change = snap.change?.kind;
        if (!['replace', 'prepend', 'append', 'settle-assistant'].includes(change)) return clear();
        const full = revision === undefined || snap.revision !== revision + 1 ||
          change === 'replace' || (change === 'prepend' && !current);
        revision = snap.revision;
        if (full) current = undefined;
        const entries = full ? snap.entries : change === 'append' ? snap.change.entries : [];
        if (!Array.isArray(entries)) return clear();
        let prefix;
        for (const entry of entries) {
          if (entry.type !== 'event') continue;
          const event = entry.event;
          if (event.type !== 'turn/start' && event.type !== 'turn/end') continue;
          const turn = event.data?.turn;
          if (!Number.isSafeInteger(turn) || turn < 1 || !Number.isSafeInteger(event.seq) ||
              event.seq < 0 || Object.is(event.seq, -0)) return clear();
          if (event.type === 'turn/start') {
            const previous = current ?? prefix;
            if (previous && (previous.end === undefined || previous.end >= event.seq ||
                turn !== previous.turn + 1)) return clear();
            current = { turn, seq: event.seq };
          } else if (current?.turn === turn && current.seq < event.seq && current.end === undefined) {
            current = { ...current, end: event.seq, reason: event.data.reason?.kind };
          } else if (full && !current && !prefix) {
            // A loaded page can begin with the end of an older turn. It is
            // never a display target; only a later, ordered start qualifies.
            prefix = { turn, end: event.seq };
          } else return clear();
        }
        return current;
      };
    }

    function phase(turn, running, pending, id) {
      if (pending !== undefined) {
        if (pending?.sessionId !== id || typeof pending.key !== 'string' || !pending.key.trim() || !waiting.has(pending.kind) ||
            (pending.turn !== undefined && pending.turn !== turn.turn)) return;
        if (turn.end || !running) return '同期中';
        // Session-scoped requests need not carry a turn. From turn two on,
        // an older request cannot be attributed to this turn by Session alone.
        if (turn.turn > 1 && pending.turn === undefined) return '同期中';
        return waiting.get(pending.kind);
      }
      if (turn.end) return running ? '同期中' : ended.get(turn.reason);
      return running ? '進行中' : '同期中';
    }

    function bind(ctx, id) {
      if (typeof id !== 'string' || !id.trim()) return;
      const live = ctx.sessions.binding(id);
      if (!live || live.sessionId !== id || ctx.remote.$host.isLoopback !== true) return;
      const { state: connection, generation } = ctx.get('connection');
      const epoch = generation?.getSnapshot()?.id;
      const panel = ctx.layout?.panelInfo;
      if (!Number.isSafeInteger(epoch) || epoch < 1 || !panel) return;
      const status = ctx.uiSession.sessionStatus;
      const sessions = ctx.sessions.list, workspaces = ctx.workspaces.list;
      const grants = ['session/list', 'session/follow', 'session/events'].map(a => ctx.remoteAccess.source('session', id, a));
      const readTurn = timeline(live.eventSource);
      let identity;
      function read() {
        if (connection.getSnapshot() !== 'connected' || generation.getSnapshot()?.id !== epoch ||
            panel.getSnapshot()?.activePanelId !== null || grants.some(g => g.getSnapshot() !== true) ||
            ctx.sessions.binding(id) !== live) return;
        const list = sessions.getSnapshot(), ws = workspaces.getSnapshot();
        const row = list.byId[id], state = live.session.getSnapshot(), flags = status.getSnapshot().get(id);
        if (list.phase !== 'ready' || ws.phase !== 'ready' || ws.state !== 'idle' || ws.archivedSessionIds.includes(id) ||
            !list.ids.includes(id) || row?.id !== id || row.retainedBy?.mainView !== 1 || row.blank !== false ||
            row.parentId !== undefined || row.origin !== undefined || row.formatStatus !== 'current' ||
            state.sessionId !== id || state.blank !== false || state.removed !== false ||
            state.subagent !== null || state.openState !== 'open') return;
        // Navigation briefly retains both old and new main views. Don't
        // follow either until the user explicitly opens a single selection.
        for (const key in list.byId) {
          if (key !== id && list.byId[key]?.retainedBy?.mainView > 0) return;
        }
        const owners = ws.items.filter(w => w.sessionIds.includes(id));
        const workspace = owners[0]?.workspaceId;
        const turn = readTurn();
        if (!turn || typeof workspace !== 'string' || !workspace.trim() || owners.length !== 1) return;
        if (identity && (identity.workspace !== workspace || identity.turn !== turn.turn || identity.seq !== turn.seq ||
            (identity.end && (identity.end !== turn.end || identity.reason !== turn.reason)))) return;
        identity = { workspace, ...turn };
        if (typeof flags?.running !== 'boolean' || flags.running !== row.running ||
            flags.running !== state.running || state.pendingSubmissions.length || state.awaitingFirstTurn) return '同期中';
        return phase(turn, flags.running, flags.pendingInteraction, id);
      }
      const sources = new Set([live.session, live.eventSource, sessions, workspaces, status, connection, generation, panel, ...grants]);
      if (!read()) return;
      return {
        read,
        watch(update) {
          const releases = [];
          const dispose = () => { for (const off of releases.splice(0)) off(); };
          try { for (const source of sources) releases.push(source.subscribe(update)); }
          catch (error) { dispose(); throw error; }
          return dispose;
        },
      };
    }

    // No navigation, links, scripts, storage, or caller-supplied text in the
    // secondary document. Presentation is limited to the fixed labels above.
    function panel(doc, hide) {
      doc.title = '作業モニター';
      doc.documentElement.lang = 'ja';
      function el(tag, parent, text) {
        const node = doc.createElement(tag);
        if (text) node.textContent = text;
        parent.appendChild(node);
        return node;
      }
      const referrer = el('meta', doc.head);
      referrer.name = 'referrer'; referrer.content = 'no-referrer';
      el('style', doc.head, [
        '*{box-sizing:border-box}body{margin:0;background:#11202c;color:#f0f8fb;font:13px/1.4 system-ui,sans-serif}',
        'main{--tone:#7ae3ce;display:grid;min-height:100dvh;align-content:space-between;gap:5px;padding:10px 14px}',
        'header,footer,section{display:flex;align-items:center;justify-content:space-between;gap:10px}',
        'header,footer{color:#c3d5df;font-size:12px}section{justify-content:flex-start;gap:14px}',
        'strong{font-size:clamp(18px,7vw,26px);letter-spacing:.04em}i{height:24px;width:24px;flex:none;',
        'border:5px solid var(--tone);border-radius:50%}main[data-tone=wait]{--tone:#ffcc73}',
        'main[data-tone=sync]{--tone:#aec0cf}main[data-tone=end]{--tone:#b5c0ff}',
        'main[data-tone=end] i{border-radius:6px}main[data-tone=wait] i{border-radius:4px;border-width:0 7px}',
        'button{font:inherit;color:inherit;border:1px solid #566b79;background:transparent;border-radius:7px;',
        'padding:3px 9px;cursor:pointer}button:hover{background:#304554}label{display:flex;gap:5px;align-items:center}',
        'input{margin:0;accent-color:#7ae3ce}small{color:var(--tone);font:inherit}main.flash{box-shadow:inset 0 0 0 3px var(--tone)}',
      ].join(''));
      const root = el('main', doc.body), head = el('header', root);
      el('span', head, '作業モニター');
      const button = el('button', head, '隠す');
      button.onclick = hide;
      const middle = el('section', root);
      el('i', middle).setAttribute('aria-hidden', 'true');
      const status = el('strong', middle);
      const foot = el('footer', root);
      const label = el('label', foot), notify = el('input', label);
      notify.type = 'checkbox';
      el('span', label, '窓内で変化を通知');
      const note = el('small', foot);
      const reset = () => { note.textContent = ''; root.classList.remove('flash'); };
      notify.onchange = () => { reset(); note.setAttribute('aria-live', notify.checked ? 'polite' : 'off'); };
      let previous;
      return {
        root,
        update(text, visible) {
          if (!visible) reset();
          if (status.textContent === text) return;
          reset();
          status.textContent = text;
          root.dataset.tone = text === '同期中' ? 'sync' : text === '進行中' ? 'run'
            : text.endsWith('待ち') ? 'wait' : 'end';
          if (text === '同期中') return;
          if (visible && notify.checked && previous && previous !== text && text !== '進行中') {
            root.classList.add('flash'); note.textContent = '状態が変化';
          }
          previous = text;
        },
      };
    }

    function show(ctx, id, announce) {
      let popup, doc, view, release, timer, timeout, frame, active = false, done = false;
      const close = (reason = '', unmount = false) => {
        if (done) return;
        done = true;
        clearTimeout(timeout);
        clearInterval(timer);
        release?.();
        window.removeEventListener('pagehide', leave);
        try {
          if (popup && !popup.closed && (!doc || popup.document === doc)) {
            popup.removeEventListener('pagehide', hidden);
            doc?.removeEventListener('visibilitychange', update);
            popup.cancelAnimationFrame(frame);
            doc?.body?.replaceChildren();
            popup.close();
          }
        } catch { /* The browser already detached or navigated the window. */ }
        if (!unmount) announce('off', reason);
      };
      const leave = () => close();
      const hidden = () => close(active ? '' : unavailable);
      function update() {
        if (done) return;
        try {
          if (popup.closed) return close(active ? '' : unavailable);
          if (doc !== popup.document || popup.location.href !== 'about:blank' || !view.root.isConnected) return close(unavailable);
          const text = target.read();
          if (!text) return close(active ? '' : noTarget);
          view.update(text, active && doc.visibilityState === 'visible');
        } catch { close(unavailable); }
      }
      let target;
      try {
        if (window !== window.top || window.dshDesktop || '__TAURI_INTERNALS__' in window ||
            '__DSH_NATIVE_PICKER__' in window || !['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname)) {
          close('ローカル Web 版でのみ開けます'); return;
        }
        target = bind(ctx, id);
        if (!target) { close(noTarget); return; }
        popup = window.open('about:blank', '_blank', 'popup,width=308,height=158');
        if (!popup || popup === window || popup.closed || popup.location.href !== 'about:blank') {
          popup = undefined; close(unavailable); return;
        }
        popup.opener = null;
        if (popup.opener !== null) { close(unavailable); return; }
        doc = popup.document;
        view = panel(doc, hidden);
        announce('opening');
        release = target.watch(update);
        popup.addEventListener('pagehide', hidden);
        doc.addEventListener('visibilitychange', update);
        window.addEventListener('pagehide', leave);
        timer = setInterval(update, 750);
        timeout = setTimeout(() => { if (!active) close(unavailable); }, 3000);
        update();
        if (done) return;
        function confirmVisible() {
          if (done) return;
          try {
            const box = view.root.getBoundingClientRect();
            if (doc.visibilityState !== 'visible' || box.width < 210 || box.height < 105 ||
                popup.innerWidth > 560 || popup.innerHeight > 380 ||
                doc.documentElement.scrollWidth > popup.innerWidth ||
                doc.documentElement.scrollHeight > popup.innerHeight) return close(unavailable);
            update();
            if (done) return;
            clearTimeout(timeout);
            active = true;
            announce('on');
          } catch { close(unavailable); }
        }
        // Let the browser render once before acknowledging a visible window.
        frame = popup.requestAnimationFrame(() => {
          if (done) return;
          try { frame = popup.requestAnimationFrame(confirmVisible); }
          catch { close(unavailable); }
        });
        return close;
      } catch { close(unavailable); }
    }

    return {
      inject: ['slots', 'layout', 'sessions', 'workspaces', 'uiSession', 'uiSession.sessionStatus', 'connection', 'remote', 'remoteAccess'],
      apply(ctx) {
        function Action({ sessionId }) {
          const handle = React.useRef();
          const [state, setState] = React.useState({ phase: 'off' });
          React.useLayoutEffect(() => {
            setState({ phase: 'off' });
            return () => { handle.current?.('', true); handle.current = undefined; };
          }, [sessionId]);
          const active = state.phase === 'on';
          const label = active ? '作業モニターを隠す' : '作業モニターを開く';
          return h('button', { type: 'button', title: state.error || label, 'aria-label': label,
            'aria-pressed': active, 'aria-description': state.error, disabled: state.phase === 'opening',
            style: { display: 'inline-flex', gap: 5, alignItems: 'center', padding: 5, font: 'inherit',
              color: 'inherit', border: 'none', borderRadius: 6, background: active ? '#60a5fa40' : 'transparent', cursor: 'pointer' },
            onClick() {
              if (handle.current) { handle.current(); return; }
              handle.current = show(ctx, sessionId, (phase, error) => {
                if (phase === 'off') handle.current = undefined;
                setState({ phase, error });
              });
            } },
          h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', strokeWidth: 1.8, stroke: 'currentColor',
            fill: 'none', strokeLinejoin: 'round', 'aria-hidden': true },
          h('rect', { x: 2, y: 4, width: 20, height: 16, rx: 3 }), h('path', { d: 'M6 12h3l2-4 2 8 2-4h3' })),
          state.error && h('span', { role: 'alert', style: { fontSize: '12px' } }, '表示不可'));
        }
        ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, id: 'tobkiri.work-glance', order: 72 }, Action));
      },
      glance: { phase, timeline, bind, show },
    };
  },
});
