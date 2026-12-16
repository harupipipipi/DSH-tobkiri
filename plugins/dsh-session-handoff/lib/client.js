window.__ModuleLoader__.load({
  id: 'dsh-tobkiri-session-handoff',
  factory(require) {
    const R = require('react'), h = R.createElement;
    const name = 'tobkiri-session-handoff';
    const denied = '宛先または権限を確認できません。対象をこのタブで開き直してください。';
    const changed = '会話の版、場所、権限または入力欄が変わりました。一覧を更新して選び直してください。';
    const invalid = '通常の文章だけを入力してください。空白のみ・コマンド・会話参照・制御文字は使えません。';
    const existing = '宛先に下書きや添付、送信待ちがあります。上書きしません。';
    const expired = '確認の有効期限が切れました。もう一度内容を確認してください。';
    class Refusal extends Error {}
    const staleDrafts = new WeakSet();
    function check(ok, reason = denied) { if (!ok) throw new Refusal(reason); }
    function plain(text) {
      return typeof text === 'string' && text.length <= 4000 && !!text.trim() &&
        !/[\p{Cc}\p{Cf}\p{Cs}\uFFFC\u2028\u2029]/u.test(text.replaceAll('\n', '')) &&
        !/(?:^\s*\/|dsh-session:)/imu.test(text.normalize('NFKC'));
    }

    function binding(ctx, id, main) {
      const list = ctx.sessions.list.getSnapshot(), groups = ctx.workspaces.list.getSnapshot();
      const row = list.byId[id], live = ctx.sessions.binding(id);
      const state = live?.session.getSnapshot();
      const status = ctx.uiSession.sessionStatus.getSnapshot().get(id);
      const role = main ? 'mainView' : 'recentViews';
      return ctx.remote.$host.isLoopback === true && list.phase === 'ready' &&
        groups.phase === 'ready' && groups.state === 'idle' && !groups.archivedSessionIds.includes(id) &&
        list.ids.includes(id) && row?.id === id && row.retainedBy[role] > 0 &&
        row.origin === undefined && row.parentId === undefined && row.blank === false &&
        row.running === false && row.formatStatus === 'current' &&
        live?.sessionId === id && state?.sessionId === id && state.openState === 'open' &&
        state.removed === false && state.running === false && state.subagent === null &&
        !state.pendingSubmissions.length && status?.running === false && !status.pendingInteraction &&
        [name, 'session/list', 'session/follow', 'session/prompt'].every(action =>
          ctx.remoteAccess.source('session', id, action).getSnapshot() === true) ? live : undefined;
    }

    async function read(source, targets, signal) {
      const reply = await fetch('/api/tobkiri-session-handoff', {
        method: 'POST', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: { 'Content-Type': 'application/json', 'X-Tobkiri-Handoff': '1' },
        signal, body: JSON.stringify({ source, targets }),
      });
      check(reply.ok);
      const { rows } = await reply.json();
      check(Array.isArray(rows) && rows.every(row => targets.includes(row.id) && row.version));
      return rows;
    }

    // No submission method: the only mutation is an empty-composer fill in
    // this page. Access, generation, session cut and draft revision must agree.
    function flow(ctx, source, inspect = read) {
      let pending;
      const generations = new WeakMap();
      const reset = () => { pending = undefined; };
      function current(row) {
        const from = binding(ctx, source, true), to = binding(ctx, row.id, false);
        check(from && to && row.id !== source);
        check(!staleDrafts.has(to), '別タブで入力欄が変更されました。送信せず、再読み込みして確認してください。');
        const resolver = to.ctx.get('conversation')?.input;
        const input = resolver?.for(to.ctx);
        check(input?.canInsertReferences());
        const state = input.state.getSnapshot();
        check(state.phase === 'plain' && !state.claim && state.draft === '' && !state.attachmentIds.length &&
          !state.occurrences.length && !state.queue.length && Number.isSafeInteger(state.draftRev), existing);
        return { from, to, resolver, input, rev: state.draftRev };
      }
      function match(saved, row) {
        const now = current(row);
        check(now.from === saved.from && now.to === saved.to && now.input === saved.input &&
          now.rev === saved.rev, changed);
        return now;
      }
      async function verify(row, signal) {
        const [fresh] = await inspect(source, [row.id], signal);
        signal.throwIfAborted();
        check(fresh && fresh.id === row.id && fresh.version === row.version, changed);
      }
      return {
        reset,
        visible(row) {
          const seen = generations.get(row);
          return seen?.has(ctx.sessions.binding(source)) && seen.has(ctx.sessions.binding(row.id));
        },
        remaining(view) {
          if (!pending || pending.view !== view) return 0;
          return Math.max(0, Math.ceil(Math.min(pending.until - performance.now(), pending.wall - Date.now())));
        },
        async list(signal) {
          reset();
          const from = binding(ctx, source, true);
          check(from);
          const ids = ctx.sessions.list.getSnapshot().ids.filter(id => id !== source &&
            binding(ctx, id, false)).slice(0, 24);
          const seen = new WeakSet([from, ...ids.map(id => ctx.sessions.binding(id))]);
          const rows = await inspect(source, ids, signal);
          signal.throwIfAborted();
          check(binding(ctx, source, true) === from, changed);
          return rows.filter(row => ids.includes(row.id) && binding(ctx, row.id, false)).map(row => {
            check(seen.has(ctx.sessions.binding(row.id)), changed);
            generations.set(row, seen);
            return Object.freeze(row);
          });
        },
        async review(row, text, signal) {
          reset();
          check(plain(text), invalid);
          const before = current(row);
          await verify(row, signal);
          match(before, row);
          const view = Object.freeze({ row: Object.freeze({ ...row }), text });
          pending = { view, before, until: performance.now() + 60000, wall: Date.now() + 60000 };
          return view;
        },
        async place(view, signal) {
          const ticket = pending;
          reset(); // claim synchronously, even when verification fails
          check(ticket && ticket.view === view && plain(view.text), changed);
          check(performance.now() < ticket.until && Date.now() < ticket.wall, expired);
          const { row, text } = view;
          await verify(row, signal);
          const { resolver, to, input } = match(ticket.before, row);
          check(performance.now() < ticket.until && Date.now() < ticket.wall, expired);
          check(resolver.requestDraftInitialization(to, { prompt: text, whenDraftExists: 'keep' }) === 'applied', existing);
          check(input.state.getSnapshot().draft === text, '反映結果を確認できません。再操作せず宛先の入力欄を確認してください。');
          // The already-open retained generation is selected synchronously.
          check(binding(ctx, row.id, false) === to, '反映後に宛先が変わりました。入力欄を確認してください。');
          ctx.uiWorkspace.openSession(row.id);
          input.notify('info', '下書きのみ・未送信です。送信は通常の入力欄から行ってください。');
        },
      };
    }

    const css = [
      '.th79{min-width:0;padding:3px 8px;font:13px/1.55 system-ui,sans-serif;overflow-wrap:anywhere}',
      '.th79 .box{max-height:48dvh;overflow:auto;padding:12px;border:1px solid #8796aa77;border-radius:12px}',
      '.th79 p{margin:5px 0}.th79 :is(button,textarea){font:inherit;color:inherit;border:1px solid #8596ac88;border-radius:8px;padding:5px 10px}',
      '.th79 button{cursor:pointer}.th79 button:not(.action):hover{background:#8596ac22}.th79 button:disabled{opacity:.65;cursor:default}',
      '.th79 button.action{background:#3155bb;color:white}.th79 button.action:enabled:hover{background:#203f9c}.th79 :focus-visible{outline:2px solid #839df6}',
      '.th79 .bar{display:flex;flex-wrap:wrap;gap:7px;align-items:center;margin-top:6px}',
      '.th79 .choices{max-height:22dvh;overflow:auto}.th79 label{display:block;cursor:pointer;padding:6px;border-bottom:1px solid #8596ac44}',
      '.th79 label:has(:checked){background:#5f97ee21}.th79 small{font-size:12px;display:block;opacity:.88}',
      '.th79 textarea{width:100%;resize:vertical;min-height:70px;background:none;box-sizing:border-box}',
      '.th79 pre{margin:7px 0;white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;background:#809abe18;padding:8px;border-radius:6px}',
      '.th79 [role=alert]{border-inline-start:3px solid #df8b32;padding-inline:8px}',
    ].join('');

    function observeGeneration(source, retire) {
      const snapshot = () => source.getSnapshot()?.id;
      return {
        snapshot,
        current: id => id !== undefined && id === snapshot(),
        subscribe: notify => source.subscribe(() => { retire(); notify(); }),
      };
    }

    function Panel({ ctx, source }) {
      const session = R.useMemo(() => flow(ctx, source), [ctx, source]);
      const [list, show] = R.useState(null), [candidate, pick] = R.useState(null);
      const [message, write] = R.useState(''), [confirmation, setView] = R.useState(null);
      const [notice, tell] = R.useState(''), [busy, wait] = R.useState(false);
      const active = R.useRef(null);
      const stop = R.useCallback(() => {
        active.current?.abort(); active.current = null; session.reset();
      }, [session]);
      R.useEffect(() => stop, [stop]);
      const sourceGeneration = ctx.connection.generation;
      // The official store withdraws the generation at loss, before a new ready.
      const connection = R.useMemo(() => observeGeneration(sourceGeneration, () => {
        stop(); wait(false);
        show(previous => previous === null ? null : { rows: [] });
        pick(null); setView(null); tell('');
        // Keep the typed text in this pane, not the old recipient or confirmation.
      }), [sourceGeneration, stop]);
      const generation = R.useSyncExternalStore(connection.subscribe, connection.snapshot);
      const connected = generation !== undefined;
      const fresh = connected && list?.generation === generation;
      const rows = fresh ? list.rows : list === null ? null : [];
      const selected = fresh ? candidate : null, view = fresh ? confirmation : null;
      const connectionNotice = rows === null || fresh ? '' : connected
        ? '接続が変わりました。宛先一覧を更新して、選び直してください。'
        : '接続を確認できません。復旧後に宛先一覧を更新してください。';

      R.useEffect(() => {
        if (!rows?.length || busy) return;
        let disposed = false;
        const refresh = () => {
          if (disposed || active.current || !connection.current(generation)) return;
          const visible = rows.filter(session.visible);
          if (visible.length === rows.length) return;
          show({ generation, rows: visible });
          if (visible.includes(selected)) return;
          session.reset(); setView(null); pick(null); tell(changed);
        };
        const off = ctx.sessions.list.subscribe(refresh);
        refresh();
        const timer = view && window.setTimeout(() => {
          if (disposed || active.current || !connection.current(generation)) return;
          session.reset(); setView(null); tell(expired);
        }, session.remaining(view));
        return () => { disposed = true; off(); window.clearTimeout(timer); };
      }, [ctx, session, rows, selected, view, busy, connection, generation]);
      function cancel() {
        stop(); wait(false); show(null); setView(null); pick(null); write('');
        tell('取り消しました。宛先の入力欄は変更していません。');
      }
      async function run(op) {
        if (active.current || !connection.current(generation) || (op !== 'list' && !fresh)) return;
        const ctrl = new AbortController();
        active.current = ctrl; wait(true); tell('');
        const live = () => active.current === ctrl && !ctrl.signal.aborted && connection.current(generation);
        try {
          if (op === 'list') {
            show({ generation, rows: [] }); pick(null); setView(null);
            const result = await session.list(ctrl.signal);
            if (live()) show({ generation, rows: result });
          } else if (op === 'review') {
            const result = await session.review(selected, message, ctrl.signal);
            if (live()) setView(result);
          } else {
            await session.place(view, ctrl.signal);
            if (live()) { show(null); write(''); pick(null); setView(null); }
          }
        } catch (error) {
          if (live()) {
            tell(error instanceof Refusal ? error.message : '確認できません。再操作の前に宛先の入力欄を確認してください。');
            if (op !== 'list' && selected && error instanceof Refusal && error.message === changed) {
              show({ generation, rows: rows.filter(row => row !== selected) });
            }
            setView(null); pick(null);
          }
        } finally {
          if (active.current === ctrl) { active.current = null; wait(false); }
        }
      }
      const btn = (title, fn, disabled = false, primary = false) =>
        h('button', { type: 'button', onClick: fn, disabled, className: primary ? 'action' : undefined }, title);
      const describe = row => h('span', null,
        h('strong', null, h('bdi', null, row.title)),
        h('small', null, 'ID: ', h('bdi', null, row.id)),
        h('small', null, '場所: ', h('bdi', null, row.place)),
        h('small', null, 'Workspace: ', row.workspace,
          ' / 版 ', row.revision, ' / ', row.mode));
      return h('section', { className: 'th79', 'aria-label': '会話への下書き', onKeyDown: e => {
        e.stopPropagation();
        if (e.key === 'Escape' && !e.nativeEvent.isComposing && rows) cancel();
      } },
      h('style', null, css),
      !rows ? btn('別の会話に下書き', () => run('list'), !connected) :
        h('div', { className: 'box' },
          h('strong', null, '未送信の下書き', view ? 'を確認' : 'を作成'),
          view ? h('div', null, describe(view.row),
            h('pre', { dir: 'auto', 'aria-label': '確定する文章' }, view.text),
            h('p', null, '確認は60秒間有効です。宛先を開き、空の入力欄にだけ置きます。自動送信はしません。')) :
            h('div', null,
              h('p', null, 'このタブで最近開いた同じワークスペースの会話から、待機中のものを最大24件表示します。'),
              h('div', { className: 'choices', role: 'radiogroup', 'aria-label': '宛先の会話' }, ...rows.map(row => h('label', { key: row.id },
                h('input', { type: 'radio', name: name + source, checked: selected === row, disabled: busy || !connected, onChange: () => { pick(row); tell(''); } }),
                ' ', describe(row)))),
              !busy && !rows.length && !notice && !connectionNotice && h('p', { role: 'status' }, '対象なし。宛先を一度このタブで開いてから戻り、更新してください。'),
              (rows.length > 0 || message) && h('textarea', { rows: 3, value: message, disabled: busy,
                placeholder: '手入力した文章のみ。機密情報は入力しないでください。', 'aria-label': '引き渡す文章',
                onChange: e => { write(e.target.value); tell(''); } }),
              message && !plain(message) && h('p', { role: 'alert' }, message.length > 4000 ? '4,000文字以内で入力してください。' : invalid)),
          h('div', { className: 'bar' },
            view ? btn('下書きを置いて開く', () => run('place'), busy || !connected, true)
              : btn('内容を確認', () => run('review'), busy || !connected || !selected || !plain(message), true),
            view ? btn('編集に戻る', () => { session.reset(); setView(null); }, busy)
              : btn('更新', () => run('list'), busy || !connected),
            btn('取消', cancel), busy && h('span', { role: 'status' }, '確認中…'))),
      (connectionNotice || notice) && h('p', { role: rows ? 'alert' : 'status' }, connectionNotice || notice));
    }

    return {
      inject: ['slots', 'connection', 'remote', 'remoteAccess', 'sessions', 'uiSession', 'uiSession.sessionStatus', 'workspaces', 'uiWorkspace'],
      apply(ctx) {
        if (!ctx.remote.$host.isLoopback) return;
        // Another page may have changed a retained composer's persisted
        // draft. Use the key only to refuse; never read the stored document.
        ctx.effect(() => {
          const changed = ({ key }) => {
            const prefix = 'dsh.conversation.';
            if (key !== null && !key.startsWith(prefix)) return;
            const ids = key === null ? ctx.sessions.list.getSnapshot().ids : [key.slice(prefix.length)];
            for (const id of ids) {
              const live = ctx.sessions.binding(id);
              if (live) staleDrafts.add(live);
            }
          };
          window.addEventListener('storage', changed);
          return () => window.removeEventListener('storage', changed);
        }, 'handoff: invalidate drafts changed on another page');
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock', id: name, order: 44,
          inject: id => ({ handoffSource: id, hooks: { handoffOwner: ctx.remoteAccess.source('session', id, name) } }),
        }, ({ handoffSource, useHandoffOwner }) => useHandoffOwner(value => value)
          ? h(Panel, { key: handoffSource, ctx, source: handoffSource }) : null));
      },
      handoff: { flow, plain, observeGeneration },
    };
  },
});
