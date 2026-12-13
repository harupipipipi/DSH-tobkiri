(() => {
  const pkg = 'dsh-tobkiri-agent-target-comparison', namespace = 'tobkiriAgentTargetComparison';
  const seq = n => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER;
  const id = s => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_+.:/@-]{0,127}$/.test(s);
  const session = s => typeof s === 'string' && s.length <= 256 && !!s.trim()
    && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s);
  const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v)
    && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
  const preset = v => exact(v, ['kind', 'id']) && v.kind === 'preset' && id(v.id);
  const ref = v => v === null || preset(v);
  const model = v => exact(v, ['kind', 'provider', 'id']) && v.kind === 'model' && id(v.provider) && id(v.id);
  const generation = s => typeof s === 'string' && /^[0-9a-f]{16}$/.test(s);
  const publicTools = ['workflow', 'subagent', 'subagent_fork', 'ask_user_question', 'run_code'];
  const delta = v => exact(v, ['count', 'names']) && seq(v.count) && v.count <= 1024
    && Array.isArray(v.names) && v.names.length <= v.count && v.names.every(k => publicTools.includes(k))
    && new Set(v.names).size === v.names.length;
  const entry = v => [null, 'other', 'foreground', 'both'].includes(v);
  function valid(v) {
    if (v?.kind === 'unknown') return exact(v, ['kind']);
    if (!seq(v?.last) || !model(v.model)) return false;
    if (v.kind === 'roster') return exact(v, ['kind', 'last', 'model', 'choices'])
      && Array.isArray(v.choices) && v.choices.length <= 128 && v.choices.every(preset)
      && new Set(v.choices.map(r => r.id)).size === v.choices.length;
    return v.kind === 'comparison' && exact(v, ['kind', 'last', 'model', 'permission', 'active', 'target',
      'from', 'to', 'here', 'there', 'added', 'removed'])
      && id(v.permission) && preset(v.active) && preset(v.target) && generation(v.from) && generation(v.to)
      && entry(v.here) && entry(v.there) && delta(v.added) && delta(v.removed);
  }
  function codec(name, check) {
    return { mode: 'strict', typeSymbol: pkg + '#' + name, create: () => ({ parse(value) {
      if (!check(value)) throw Error('Invalid comparison ' + name);
      return value;
    } }) };
  }
  const wire = { package: pkg, descriptors: [{
    id: pkg + '#' + namespace + '/read', namespace, method: 'read', service: namespace,
    invocation: { kind: 'direct' }, result: codec('report', valid),
    parameters: Object.entries({ sessionId: session, last: seq, target: ref }).map(([name, check]) => ({
      source: 'json', name, wire: name, codec: codec(name, check),
    })),
  }] };
  if (typeof window === 'undefined') { module.exports = { wire, seq, session, id, ref, valid, publicTools }; return; }

  window.__ModuleLoader__.load({
    id: pkg,
    factory(require) {
      const React = require('react'), h = React.createElement;
      const title = '@agent 候補を比較';
      const labels = {
        other: '同名の登録・形式不明',
        foreground: '結果を返す形式',
        both: '結果 / ジョブID',
      };
      const css = [
        '.tk-at{overflow:auto;min-height:0;padding:8px;font:13px/1.55 system-ui;overflow-wrap:anywhere}',
        '.tk-at p{margin:6px 0}.tk-at h3{margin:10px 0 4px;font-size:13px;font-weight:650}',
        '.tk-at small{display:block;font-size:12px}.tk-at :is(button,select){font:inherit;display:block;width:100%;box-sizing:border-box;padding:5px;background:Canvas;color:CanvasText;border:1px solid GrayText;border-radius:6px;margin:6px 0}',
        '.tk-at :focus-visible{outline:2px solid Highlight}.tk-at :disabled{opacity:.6}',
        '.tk-at article{border-top:1px solid GrayText;margin-top:10px}',
      ].join('\n');
      function Difference({ r, changed }) {
        const line = (label, delta) => h('p', null, label + ' ' + delta.count + ' 件',
          delta.names.length > 0 && h('small', null, '主な名前：' + delta.names.join('、')));
        return h('article', { 'aria-label': '照合結果' },
          h('h3', null, '会話 #' + r.last + ' 時点'),
          changed && h('p', { role: 'status' }, '登録世代が変わりました。旧結果は破棄しました。'),
          r.model.id === r.target.id && h('strong', null, '同じIDでも別の対象です。'),
          h('p', null, '現 Agent：', h('bdi', null, r.active.id), h('small', null, '世代 ' + r.from)),
          h('p', null, '候補：', h('bdi', null, r.target.id), h('small', null, '世代 ' + r.to)),
          h('small', null, '世代はこの起動中のみ有効。保存した Flow の版ではありません。'),
          h('h3', null, 'workflow の直下登録'),
          h('p', null, '現：' + (labels[r.here] ?? 'なし'), h('br'), '候補：' + (labels[r.there] ?? 'なし')),
          [r.here, r.there].some(t => t === 'both' || t === 'foreground') && h('p', null,
            '一致した欄：script と meta が必須。結果は runId・agentsStarted・result。ジョブID形式では jobId・runId。'),
          h('small', null, '一部の欄だけを照合。実装元・別名・内部登録とモデル入出力の互換性は未確認です。'),
          h('h3', null, '直下のツール名の差'),
          line('候補にのみ', r.added), line('現 Agent にのみ', r.removed),
          h('small', null, '現 Agent と候補の登録内容を比較。同じ世代でも会話固有の登録は異なります。'),
          h('h3', null, '権限は引き継ぎません'),
          h('p', null, '現設定：', h('bdi', null, r.permission), h('br'), '候補の権限差：不明'),
          h('small', null, '保存 Flow、画像、子の同意や費用は照合できません。登録は許可を意味しません。'));
      }
      function install(ctx) {
        const rpc = ctx.remote[namespace], resets = new Set();
        // connection/reset signals establishment, not loss. Observe the public
        // generation as well; keep only its monotone id, never the Host facts.
        const connection = ctx.connection.generation;
        const currentId = () => connection.getSnapshot()?.id;
        const subscribe = notify => connection.subscribe(notify);
        const useConnectionId = () => React.useSyncExternalStore(subscribe, currentId);
        ctx.on('connection/reset', () => { for (const invalidate of resets) invalidate(); });
        function Page({ sessionId, locked, connectionId }) {
          const [state, show] = React.useState({});
          const revision = React.useRef(0), panel = React.useRef(null);
          React.useLayoutEffect(() => {
            const box = panel.current;
            if (state.busy) box?.focus({ preventScroll: true });
            else if (state.stale || state.roster) {
              box?.querySelector('select:enabled,button:enabled')?.focus({ preventScroll: true });
            }
          }, [state]);
          const binding = ctx.sessions.binding(sessionId);
          const invalidate = React.useCallback(() => {
            revision.current++;
            show({ stale: true });
          }, []);
          React.useEffect(() => {
            resets.add(invalidate);
            const off = binding?.eventSource.subscribe(invalidate);
            return () => { revision.current++; resets.delete(invalidate); off?.(); };
          }, [binding, invalidate]);
          React.useEffect(() => {
            if (!state.until) return;
            const timer = setTimeout(invalidate, Math.max(0, state.until - Date.now()));
            return () => clearTimeout(timer);
          }, [state.until, invalidate]);

          async function read(target) {
            if (locked || !binding || state.busy || currentId() !== connectionId) return;
            const gen = ++revision.current;
            const current = () => gen === revision.current && currentId() === connectionId;
            const roster = target && state.roster;
            const previous = state.report;
            const until = roster ? state.until : Date.now() + 120000;
            show({ busy: true, roster, target, until });
            try {
              const visible = binding.session.getSnapshot();
              if (visible.openState !== 'open' || visible.removed || visible.subagent) throw Error();
              const last = binding.eventSource.getSnapshot().entries.findLast(e => e.type === 'event')?.event.seq;
              if (!seq(last) || (roster && roster.last !== last)) throw Error();
              const reply = await rpc.read(sessionId, last, target);
              if (!current()) return;
              const r = reply.value;
              if (!reply.ok || !valid(r) || r.last !== last || Date.now() >= until
                || binding !== ctx.sessions.binding(sessionId)) throw Error();
              if (!target && r.kind === 'roster') show({ roster: r, until });
              else if (target && r.kind === 'comparison' && r.target.id === target.id
                && r.model.provider === roster.model.provider && r.model.id === roster.model.id) {
                const changed = previous?.target.id === target.id && (previous.to !== r.to || previous.from !== r.from);
                show({ report: r, roster, target, until, changed });
              } else throw Error();
            } catch {
              if (current()) show({ stale: true });
            }
          }
          const { roster, target, busy, report } = state;
          const disabled = !!(locked || busy || !binding);
          // This menu normally closes on Tab. Allow traversal within our
          // controls; at either edge defer to the native close behaviour.
          function tab(e) {
            if (e.key !== 'Tab') return;
            const items = [...panel.current.querySelectorAll('select:enabled,button:enabled')];
            const pos = items.indexOf(e.target);
            const next = items[pos + (e.shiftKey ? -1 : 1)];
            if (pos >= 0 && next) { e.stopPropagation(); e.preventDefault(); next.focus(); }
          }
          return h('section', { className: 'tk-at', 'aria-label': title, tabIndex: -1, ref: panel, onKeyDown: tab },
            h('style', null, css),
            h('strong', null, '照合のみ・呼び出し不可'),
            h('small', null, 'モデルや設定を変えずに、この会話と登録済み Agent を比較します。'),
            state.stale && h('p', { role: 'status' }, '期限切れ・変更または照合不能です。候補を読み直してください。'),
            roster && h('p', null, 'モデル設定：', h('bdi', null, roster.model.provider + ' / ' + roster.model.id)),
            roster && (roster.choices.length ? h('label', null, 'Agent プリセット',
              h('select', { value: target?.id ?? '', disabled, autoFocus: true,
                onKeyDown: e => { if (['ArrowDown', 'ArrowUp'].includes(e.key)) e.stopPropagation(); },
                onChange: e => read(roster.choices.find(r => r.id === e.target.value)) },
              h('option', { value: '', disabled: true }, '比較する候補を選択'),
              roster.choices.map(c => h('option', { key: c.id, value: c.id }, '@agent ' + c.id))))
              : h('p', null, '表示できる候補はありません。')),
            busy && h('p', { role: 'status' }, '照合中…'),
            target && h('button', { type: 'button', disabled, onClick: () => read(target) }, '同じ候補を再照合'),
            report && h(Difference, { r: report, changed: state.changed }),
            h('button', { type: 'button', disabled, autoFocus: true, onClick: () => read(null) },
              roster ? '候補一覧を更新' : '候補一覧を読む'),
            h('small', null, '正常に登録された対応IDのみ。閉じた時・会話更新時・接続変更時・2分後に表示を破棄。Esc で戻る。'));
        }
        function useAllowed(props) {
          const child = props.useSession(s => s.subagent !== null);
          const listed = props.useSessions(s => s.byId[props.sessionId]?.origin === 'subagent');
          return !child && !listed;
        }
        function Open(props) {
          const connectionId = useConnectionId();
          return !useAllowed(props) ? null : h('button', {
            type: 'button', role: 'menuitem', 'data-model-menu-pane': pkg,
            style: { padding: '8px 10px', textAlign: 'start', width: '100%', color: 'inherit', cursor: 'pointer' },
            disabled: props.locked || !seq(connectionId), onClick: () => props.openPane({ key: pkg, title }),
          }, title + '　›');
        }
        function Pane(props) {
          const connectionId = useConnectionId();
          if (!useAllowed(props)) return null;
          if (!seq(connectionId)) return h('p', { role: 'status' }, '接続がありません。再接続後に候補を読み直してください。');
          // A replacement may skip an offline render. Never reuse the old roster.
          return h(Page, { key: JSON.stringify([props.sessionId, connectionId]), connectionId,
            sessionId: props.sessionId, locked: props.locked });
        }
        ctx.remoteAccess.whenAccess(namespace + '/read', function* () {
          const a = 'conversation.input.model.options', b = 'conversation.input.model.pane';
          yield ctx.slots.inject(a, () => ctx.slots.register({ name: a, id: pkg }, Open));
          yield ctx.slots.inject(b, () => ctx.slots.register({ name: b, key: pkg }, Pane));
        });
      }
      return { inject: ['remote'], async apply(ctx) {
        if (!ctx.remote.$host.isLoopback) return;
        await ctx.remote.$mount(wire);
        ctx.inject(['remote', 'remote.' + namespace, 'remoteAccess', 'slots', 'sessions', 'connection'], install);
      } };
    },
  });
})();
