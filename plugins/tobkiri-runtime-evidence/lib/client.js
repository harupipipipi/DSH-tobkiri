// One browser module. No Remote methods, credentials, message contents or persistence.
window.__ModuleLoader__.load({
  id: 'tobkiri-runtime-evidence',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const lifetime = 5 * 60 * 1000;
    const topics = {
      gateway: ['ゲートウェイ', 'Connection.state / generation', 'DSH の接続表示を確認してください。'],
      page: ['Web 画面', 'sidebar.footer.action / React commit', 'この端末のサイドバーの描画のみが対象です。'],
      session: ['現在の会話', 'Session.openState / awaitingFirstTurn / running / promptError', '対象の会話の入力欄と実行表示を確認してください。'],
      models: ['モデルの設定', 'ModelDirectory.store / status・groups・failures', '設定 → モデル、または会話のモデル選択で確認できます。'],
    };
    // Private data never enters a label, a code, or even a fallback message.
    const reasons = {
      missing: ['未確認', 'この画面に観測結果がありません。'],
      unavailable: ['利用不可', '現在参照できる情報がありません。'],
      read_failed: ['失敗', '状態を読み取れませんでした。'],
      previous: ['古い', '前の接続の情報は使っていません。新しい世代での状態変化を待っています。'],
      view_failed: ['失敗', '表示中の会話を判別できません。'],
      connected: ['実測で確認', 'この画面で Host のイベント接続が成立しました。'],
      reconnecting: ['復旧中', 'DSH が再接続を試みています。接続の確立は未確認です。'],
      disconnected: ['利用不可', 'この画面と Host の接続が切れています。'],
      mounted: ['画面の準備完了', 'Web のサイドバーを描画しました。デスクトップ側の起動受理は未確認です。'],
      loading: ['未確認', '読み込み中です。'],
      removed: ['利用不可', '現在の会話を参照できません。'],
      open_failed: ['失敗', '会話を開けませんでした。'],
      session_busy: ['失敗・復旧可能', '会話が使用中で送信できませんでした。処理が終わった後に確認してください。'],
      send_failed: ['失敗', '直前の送信に失敗しました。'],
      stop_failed: ['失敗', '停止要求に失敗しました。停止したとは判断できません。'],
      accepted: ['初回ターンの起動要求を受理', '初回の入力は受理されました。ターンの実行開始はまだ確認できません。'],
      running: ['実測で確認', '会話の実行中通知がありました。モデルの応答成功を示すものではありません。'],
      idle: ['待機', '会話は開いています。実行中の通知はありません。'],
      configured: ['設定済み', '選択中または既定のモデルが一覧にあります。'],
      no_selection: ['未確認', '選択中のモデルを確認できません。'],
      unroutable: ['利用不可', '設定されたモデルが現在の候補にありません。'],
      catalog_failed: ['失敗', '一覧の取得またはモデルの選択に失敗しました。'],
      provider_failed: ['失敗', '一覧を取得できなかったプロバイダーがあります。'],
    };

    function sessionCode(s, key) {
      if (s?.sessionId !== key) return 'missing';
      if (s.removed === true) return 'removed';
      if (s?.openState === 'error') return 'open_failed';
      if (s?.openState === 'loading') return 'loading';
      if (s?.openState !== 'open') return 'missing';
      if (s.promptError?.op === 'stop') return 'stop_failed';
      if (s.promptError?.op === 'send') {
        const code = s.promptError.error?.code;
        return code === 'session/writer-held' || code === 'session/agent-busy' ? 'session_busy' : 'send_failed';
      }
      if (s.removed !== false || s.promptError !== null || typeof s.running !== 'boolean' ||
          typeof s.awaitingFirstTurn !== 'boolean' || (s.awaitingFirstTurn && s.running)) return 'missing';
      return s.awaitingFirstTurn ? 'accepted' : s.running ? 'running' : 'idle';
    }

    function modelStatus(s) {
      if (s?.status === 'error') return ['catalog_failed'];
      if (s?.status === 'loading' || s?.status === 'selecting') return ['loading'];
      if (s?.status !== 'ready' || !Array.isArray(s.groups) || !Array.isArray(s.failures)) return ['missing'];
      // This is not an account count or a connectivity probe. A partial load
      // never turns into success just because a different group was usable.
      const counts = '一覧 ' + s.groups.length + ' 組、取得失敗 ' + s.failures.length + ' 件';
      if (s.failures.length) return ['provider_failed', counts];
      if (s.pending !== null || !s.current || typeof s.current !== 'object' ||
          Array.isArray(s.current) || typeof s.routable !== 'boolean') return ['no_selection', counts];
      return [s.routable && s.groups.length ? 'configured' : 'unroutable', counts];
    }

    function observe(ctx) {
      const { connection, uiSession } = ctx;
      const current = uiSession.adapter.current;
      const listeners = new Set();
      const seen = new WeakMap();
      let snapshot = {};
      let route, directory, closed = false, newest = 0;
      let wall, elapsed, era = 0;

      // A wall-clock correction cannot make an old observation fresh again.
      // A second clock ages labels even when the wall clock stands still.
      function clock() {
        const at = Date.now();
        const tick = globalThis.performance?.now?.() ?? at;
        const valid = Number.isSafeInteger(at) && Math.abs(at) <= 8.64e15 && Number.isFinite(tick) && tick >= 0;
        if (!valid || at < wall || tick < elapsed) era++;
        wall = at;
        elapsed = tick;
        return { at: valid ? at : null, tick, era };
      }

      function publish(next) {
        snapshot = next;
        for (const fn of listeners) fn();
      }
      function put(topic, code, note, time = clock()) {
        publish({ ...snapshot, [topic]: { code, note, at: time.at, tick: time.tick, era: time.era } });
      }
      const clear = (topic, code = 'missing') => put(topic, code, undefined, { at: null });

      // Re-read the current observable, never a callback payload. Keep only
      // the small, allowlisted projection. No-op notifications and reopening
      // the dialog cannot make old observations look younger.
      function follow(owner, topic, source, project) {
        let live = true;
        function read() {
          if (!live || owner !== route || closed) return;
          const old = seen.get(source);
          let code, note;
          try { [code, note] = project(source.getSnapshot()); }
          catch {
            // A failed read proves neither a change nor a refresh of the source.
            if (live && owner === route && !closed && snapshot[topic]?.code !== 'read_failed') put(topic, 'read_failed');
            return;
          }
          if (owner !== route || !live || closed) return;
          // A retained store can emit again for unrelated changes after
          // reconnect. Its first projection is only a baseline, not a receipt.
          const same = old?.code === code && old.note === note;
          if (old && (old.generation !== owner.generation || (old.pending && same))) {
            if (old.generation === owner.generation && snapshot[topic]?.code === 'previous') return;
            seen.set(source, { code, note, generation: owner.generation, pending: true });
            clear(topic, 'previous');
            return;
          }
          const time = same ? old.time : clock();
          if (!same) seen.set(source, { code, note, time, generation: owner.generation });
          if (same && snapshot[topic]?.code === code && snapshot[topic].note === note &&
              snapshot[topic].at === time.at && snapshot[topic].era === time.era) return;
          put(topic, code, note, time);
        }
        const off = source.subscribe(read);
        read();
        return () => { live = false; off(); };
      }

      function watchSession(owner) {
        const { view } = owner;
        return uiSession.whenAccess(view.key, 'session/state', () => {
          if (route !== owner || closed) return () => {};
          const binding = ctx.sessions.binding(view.key);
          if (!binding || binding.ctx !== view.ctx) return () => {};
          let offSession, offModels;
          try { offSession = follow(owner, 'session', binding.session, s => [sessionCode(s, view.key)]); }
          catch { put('session', 'read_failed'); }
          function watchModels() {
            let off;
            // directoryFor only joins the shared store. Never call load(),
            // select(), refresh(), retain(), or a Session action from here.
            if (directory && route === owner && !closed) {
              try { off = follow(owner, 'models', directory.directoryFor(view.key).store, modelStatus); }
              catch { put('models', 'read_failed'); }
            }
            return () => {
              off?.();
              if (route === owner) clear('models', 'unavailable');
            };
          }
          try { offModels = ctx.remoteAccess.whenAccess('models/catalog', watchModels); }
          catch { put('models', 'read_failed'); }
          return () => {
            offSession?.();
            offModels?.();
            if (route === owner) clear('session', 'unavailable');
          };
        });
      }

      function sync() {
        if (closed) return;
        let state, generation, view, viewFailed = false;
        try {
          state = connection.state.getSnapshot();
          generation = connection.generation.getSnapshot()?.id;
        } catch { state = 'error'; }
        const old = route;
        const ready = state === 'connected' && Number.isSafeInteger(generation) && generation > 0;
        const connected = ready && (generation > newest || (generation === newest && old?.code === 'connected'));
        const code = connected ? 'connected' : ready ? 'previous' : state === 'connecting' ? 'reconnecting'
          : state === 'disconnected' ? 'disconnected' : state === 'error' ? 'read_failed' : 'missing';
        if (connected) {
          newest = generation;
          try { view = current.getSnapshot(); }
          catch { viewFailed = true; }
        }
        if (old && old.code === code && old.generation === generation && old.view === view &&
            old.viewFailed === viewFailed && old.directory === directory) return;
        // Retire the old owner before disposing it: a queued observer or a
        // permission withdrawal cannot publish over the replacement.
        const owner = { generation, code, view, viewFailed, directory };
        route = owner;
        old?.release?.();
        if (closed || route !== owner) return;
        // Retire the two dependent rows in the very same frame as the
        // gateway transition, before any replacement subscriptions publish.
        const pending = viewFailed ? 'view_failed' : connected ? (view?.key ? 'unavailable' : 'missing')
          : newest ? 'previous' : 'missing';
        const inactive = { code: pending, ...(viewFailed ? clock() : { at: null }) };
        const next = { ...snapshot, session: inactive, models: inactive };
        if (old?.code !== code || old.generation !== generation) {
          next.gateway = { code, ...(code === 'missing' || code === 'previous' ? { at: null } : clock()) };
        }
        publish(next);
        if (!closed && route === owner && connected && view?.key) {
          try {
            const release = watchSession(owner);
            if (closed || route !== owner) release?.();
            else owner.release = release;
          } catch { if (route === owner) put('session', 'read_failed'); }
        }
      }

      const subscriptions = [connection.state, connection.generation, current].map(s => s.subscribe(sync));
      sync();
      return {
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        getSnapshot: () => snapshot,
        clock,
        attach(value) { directory = value; sync(); },
        mounted() { if (!closed) put('page', 'mounted'); },
        dispose() {
          closed = true;
          const old = route;
          route = undefined;
          old?.release?.();
          subscriptions.forEach(stop => stop());
          listeners.clear();
        },
      };
    }

    const styles = `
      .te-action{display:flex;align-items:center;min-width:36px;max-width:100%;flex:1}
      .te-action button{font:inherit;font-size:14px;border:0;border-radius:10px;cursor:pointer;background:transparent;color:inherit;padding:8px}
      .te-action button:hover,.te-sheet summary:hover{background:var(--dsw-alias-interactive-bg-hover,#8992a020)}
      .te-trigger{width:100%;display:flex;align-items:center;gap:8px;white-space:nowrap;overflow:hidden}
      .te-trigger svg{flex:none}
      .te-sheet{margin:auto;padding:20px;width:min(520px,94vw);max-height:88dvh;overflow:auto;box-sizing:border-box;
        border:1px solid var(--dsw-alias-border-l1,#909aa644);border-radius:18px;color:var(--dsw-alias-label-primary,CanvasText);
        background:var(--dsw-alias-bg-layer-2,Canvas);box-shadow:0 20px 70px #0003;font-family:inherit;font-size:14px;line-height:1.55;white-space:normal}
      .te-sheet::backdrop{background:#10182061}
      .te-sheet header,.te-sheet summary{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
      .te-sheet h2{font-size:19px;margin:0}
      .te-sheet details{padding-block:10px 0;border-top:1px solid var(--dsw-alias-border-l1,#909aa644)}
      .te-sheet summary{cursor:pointer;font-size:14px;font-weight:600;border-radius:6px}
      .te-sheet summary span:first-child::before{content:"▸";display:inline-block;width:16px}
      .te-sheet details[open] summary span:first-child::before{content:"▾"}
      .te-sheet summary span:last-child{padding:2px 9px;border-radius:12px;background:#8290a61f;font-size:13px}
      .te-sheet [data-tone=observed] summary span:last-child{background:#1387da25}
      .te-sheet [data-tone=warning] summary span:last-child{background:#ee9b1830}
      .te-sheet p,.te-sheet small,.te-sheet time{display:block;font-size:13px;line-height:1.6;margin:5px 0;overflow-wrap:anywhere}
      .te-sheet time,.te-sheet small{color:var(--dsw-alias-label-secondary,inherit);font-variant-numeric:tabular-nums}
      .te-sheet [data-tone]{padding-bottom:6px}
      .te-sheet header+p{margin-bottom:16px}
    `;

    function row(topic, item, now) {
      const [title, usual, guide] = topics[topic];
      const { code, note, at } = item ?? { code: 'missing', at: null };
      const source = code === 'view_failed' ? 'uiSession.adapter.current' :
        code === 'previous' ? topics.gateway[1] : usual;
      const [label, message] = reasons[code];
      const untimed = item?.era !== undefined && (at === null || now.at === null);
      const stale = at !== null && (now.era !== item.era || now.at - at >= lifetime || now.tick - item.tick >= lifetime);
      const tone = untimed || stale || code.endsWith('_failed') || code === 'previous' || code === 'session_busy' ? 'warning'
        : code === 'connected' || code === 'running' ? 'observed' : 'plain';
      const stamp = at === null ? null : new Date(at).toISOString();
      return h('div', { key: topic, 'data-tone': tone },
        h('details', null,
          h('summary', null, h('span', null, title), h('span', null, untimed ? '時刻不明' : stale ? '古い' : label)),
          h('p', null, untimed ? '観測の新しさを確認できません。' : stale ? '前回の表示：' + label + '。' + message : message),
          note && h('p', null, note),
          h('small', null, (code === 'missing' || code === 'unavailable' ? '参照先：' : '出所：') + source + ' · ' + code), h('small', null, guide)),
        stamp ? h('time', { dateTime: stamp }, '観測 ' + stamp.slice(0, 19).replace('T', ' ') + ' UTC')
          : h('small', null, '観測時刻なし'));
    }

    function List({ evidence }) {
      const snapshot = React.useSyncExternalStore(evidence.subscribe, evidence.getSnapshot);
      // This timer only ages the labels. There is no automatic or manual probe.
      const [, tick] = React.useReducer(n => n + 1, 0);
      React.useEffect(() => {
        const timer = setInterval(tick, 1000);
        return () => clearInterval(timer);
      }, []);
      const now = evidence.clock();
      return Object.keys(topics).map(key => row(key, snapshot[key], now));
    }

    function Status({ wide, evidence }) {
      const dialog = React.useRef();
      const [open, show] = React.useState(false);
      React.useLayoutEffect(() => { evidence.mounted(); }, [evidence]);
      return h('div', { className: 'te-action', lang: 'ja' },
        h('style', null, styles),
        h('button', { className: 'te-trigger', type: 'button', title: '稼働状況',
          'aria-label': '稼働状況', 'aria-haspopup': 'dialog', 'aria-expanded': open,
          onClick() { dialog.current.showModal(); show(true); } },
          h('svg', { viewBox: '0 0 20 20', width: 19, height: 19, fill: 'none',
            stroke: 'currentColor', strokeWidth: 1.6, strokeLinejoin: 'round', 'aria-hidden': true },
            h('path', { d: 'M1 10h4l3-7 4 14 3-7h4' })),
          wide && '稼働状況'),
        h('dialog', { className: 'te-sheet', 'aria-label': '稼働状況', ref: dialog, onClose: () => show(false) },
          h('header', null, h('h2', null, '稼働状況'), h('button', { type: 'button', onClick: () => dialog.current.close() }, '閉じる')),
          h('p', null, '項目を開くと根拠を確認できます。疎通試験は行いません。'),
          open && h(List, { evidence }),
          h('p', null, 'モデルの認証・応答は未確認です。'),
          h('small', null, '時刻はこの画面での初回観測・変化時刻です。5分経過、または時計が戻ると「古い」と表示します。')));
    }

    function apply(ctx) {
      ctx.inject(['slots', 'connection', 'uiSession', 'sessions', 'remoteAccess'], scope => {
        const evidence = observe(scope);
        scope.effect(() => evidence.dispose, 'tobkiri: status subscriptions');
        scope.inject(['modelDirectories'], available => {
          evidence.attach(available.modelDirectories);
          available.effect(() => () => evidence.attach(undefined), 'tobkiri: optional model directory');
        });
        scope.slots.inject('sidebar.footer.action', () => scope.slots.register({
          name: 'sidebar.footer.action', id: 'tobkiri-runtime-evidence',
          inject: () => ({ evidence }),
        }, Status));
      });
    }
    return { inject: [], apply };
  },
});
