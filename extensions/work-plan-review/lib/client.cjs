(() => {
  const pkg = 'dsh-tobkiri-work-plan-review', namespace = 'tobkiriWorkPlanReview';
  const seq = n => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER;
  const plain = (s, max) => typeof s === 'string' && s.length <= max && !!s.trim()
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s);
  const session = s => plain(s, 256);
  const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v)
    && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
  const status = { pending: '未着手', in_progress: '進行中', completed: '完了の記録' };
  const member = (choices, key) => typeof key === 'string' && Object.hasOwn(choices, key);
  const phase = { active: '有効', paused: '一時停止', blocked: '保留', complete: '完了の記録' };
  const labels = { progress: '順調', insufficient: '根拠不足', waiting: '入力待ち',
    accepted: '受理のみ（結果待ち）', partial: '一部失敗（全体は未判定）', drift: '逸脱' };
  function valid(v) {
    if (v?.kind === 'unknown') return exact(v, ['kind']);
    if (!exact(v, ['kind', 'last', 'goal', 'todos', 'team', 'pending', 'schedules', 'seal'])
      || v.kind !== 'ready' || !seq(v.last) || typeof v.seal !== 'string' || !/^[0-9a-f]{64}$/.test(v.seal)) return false;
    const { goal: g, todos, team, pending } = v;
    const ref = r => session(r.id) && seq(r.revision) && r.revision > 0;
    return (g === null || (exact(g, ['id', 'revision', 'objective', 'phase', 'activation'])
      && ref(g) && plain(g.objective, 8192) && member(phase, g.phase)
      && ['armed', 'disarmed'].includes(g.activation)))
      && Array.isArray(todos) && todos.length <= 256 && todos.every(t =>
        exact(t, ['content', 'status']) && plain(t.content, 4096) && member(status, t.status))
      && exact(team, ['enabled', 'tasks']) && typeof team.enabled === 'boolean'
      && Array.isArray(team.tasks) && team.tasks.length <= 256
      && new Set(team.tasks.map(t => t?.id)).size === team.tasks.length
      && team.tasks.every(t => exact(t, ['id', 'revision', 'subject', 'status', 'owner', 'dependencies', 'ready'])
        && ref(t) && plain(t.subject, 4096) && member(status, t.status)
        && (t.owner === null || session(t.owner)) && typeof t.ready === 'boolean'
        && Array.isArray(t.dependencies) && t.dependencies.length <= 256 && t.dependencies.every(session))
      && exact(pending, ['approval', 'question', 'other']) && Object.values(pending).every(seq)
      && (v.schedules === null || seq(v.schedules)) && JSON.stringify(v).length <= 65536;
  }
  function codec(name, check) {
    return { mode: 'strict', typeSymbol: pkg + '#' + name, create: () => ({ parse(value) {
      if (!check(value)) throw Error('Invalid plan ' + name);
      return value;
    } }) };
  }
  const wire = { package: pkg, descriptors: [{
    id: pkg + '#' + namespace + '/read', namespace, method: 'read', service: namespace,
    invocation: { kind: 'direct' }, result: codec('report', valid),
    parameters: ['sessionId', 'last'].map(name => ({
      source: 'json', name, wire: name, codec: codec(name, name === 'sessionId' ? session : seq),
    })),
  }] };

  function targets(r) {
    const items = [];
    if (r.goal) items.push({ ref: 'Goal v' + r.goal.revision, text: r.goal.objective, active: r.goal.phase === 'active' });
    r.todos.forEach((t, i) => items.push({ ref: 'Todo #' + r.last + ' / ' + (i + 1),
      text: t.content, active: t.status === 'in_progress' }));
    if (r.team.enabled) r.team.tasks.forEach(t => items.push({ ref: 'Team ' + t.id + ' v' + t.revision,
      text: t.subject, active: t.status === 'in_progress' && t.owner !== null && t.dependencies.every(id =>
        r.team.tasks.some(d => d.id === id && d.status === 'completed')) }));
    return items;
  }
  const decisive = outcome => outcome === 'progress' || outcome === 'drift';
  function blocked(r, item) {
    const p = r.pending;
    if (p.approval || p.question || p.other) return '入力待ちのため、順調・逸脱は判定しません。';
    if (r.goal && r.goal.phase !== 'active') return 'Goal が有効でないため、順調・逸脱は判定しません。';
    return item?.active ? '' : '進行中の対象でのみ、順調・逸脱を選べます。';
  }
  // Local confirmation of a human comparison, never a Host-side proof.
  // Replacing either version, the subject or the evidence invalidates it.
  const version = v => typeof v === 'string' && /^[\p{L}\p{N}][\p{L}\p{N}._:+-]{0,95}$/u.test(v);
  function comparison(r, f) {
    if (!version(f.currentVersion) || f.currentVersion !== f.evidenceVersion || !plain(f.evidence, 200)) return null;
    return JSON.stringify([r.seal, r.last, r.goal?.id, r.goal?.revision,
      f.target, f.outcome, f.observation, f.currentVersion, f.evidence]);
  }
  function review(r, form) {
    if (r.kind !== 'ready' || (!r.goal && !r.todos.length)) return 'Goal または Todo が必要です。';
    const item = targets(r)[form.target];
    if (!seq(form.target) || !item || !member(labels, form.outcome)) return '対象と所見を選択してください。';
    const p = r.pending;
    const reason = blocked(r, item);
    if (decisive(form.outcome) && reason) return reason;
    if (form.outcome === 'waiting' && !p.approval && !p.question) return 'この会話で承認・質問待ちを確認できません。';
    if (!plain(form.observation, 500)) return '判断理由を入力してください。';
    if (decisive(form.outcome)) {
      if (!version(form.currentVersion) || !version(form.evidenceVersion)) return '両方の版を記入してください。';
      if (form.currentVersion !== form.evidenceVersion) return '版が異なります。現行版の根拠がなければ「根拠不足」を選んでください。';
      const key = comparison(r, form);
      if (!key || key !== form.confirmed) return 'この版の完了結果を自分で確かめてください。';
    } else if (form.evidence || form.currentVersion || form.evidenceVersion || form.confirmed) {
      return '対象と所見を選び直してください。';
    }
    if (form.outcome !== 'drift' && form.correction) return '修正案は逸脱時だけ表示できます。';
    if (form.outcome === 'drift' && !plain(form.correction, 300)) return '修正案を記入してください。';
    return '';
  }
  const isCurrentGeneration = (source, id) => id !== undefined && source.getSnapshot()?.id === id;
  if (typeof window === 'undefined') {
    module.exports = { wire, seq, session, valid, targets, review, comparison, isCurrentGeneration };
    return;
  }

  window.__ModuleLoader__.load({
    id: pkg,
    factory(require) {
      const React = require('react'), h = React.createElement;
      const title = '作業プランの照合';
      const css = [
        '.tk-plan{box-sizing:border-box;height:100%;overflow:auto;padding:16px;font:14px/1.6 system-ui;overflow-wrap:anywhere}',
        '.tk-plan :is(h2,h3,strong){font-weight:650;margin:8px 0}.tk-plan h2{font-size:17px}',
        '.tk-plan :is(p,li){margin:6px 0}.tk-plan small{display:block;font-size:12px}',
        '.tk-plan button{display:block;font:inherit;border:0;color:white;background:#185853;border-radius:8px;padding:6px 10px;margin:12px 0;cursor:pointer}',
        '.tk-plan button:disabled{opacity:.55;cursor:default}.tk-plan :focus-visible{outline:2px solid Highlight}',
        '.tk-plan :is(article,fieldset){margin:14px 0;border:0;padding:0;border-top:1px solid GrayText;min-width:0}',
        '.tk-plan label{display:block;margin:10px 0}.tk-plan input[type=checkbox]{margin-right:6px}',
        '.tk-plan :is(textarea,select,input[type=text]){font:inherit;display:block;box-sizing:border-box;width:100%;padding:6px;border:1px solid GrayText;border-radius:6px;background:Canvas;color:CanvasText}',
        '.tk-plan bdi{white-space:pre-wrap}.tk-plan legend{font-weight:650;padding:4px 6px}',
      ].join('\n');
      function Plan({ r }) {
        const g = r.goal, p = r.pending, team = r.team;
        return h('article', null,
          h('small', null, '会話の記録 #' + r.last + ' 時点 · 完了の記録は検証済みの意味ではありません。'),
          h('h3', null, 'Goal' + (g ? ' v' + g.revision + ' · ' + phase[g.phase] : ' なし')),
          g && h('p', null, h('bdi', null, g.objective),
            h('small', null, g.id + ' · 自動継続：' + (g.activation === 'armed' ? '許可状態' : '解除状態'))),
          h('h3', null, 'Todo · ' + r.todos.length + ' 件'),
          r.todos.length ? r.todos.map((t, i) => h('p', { key: i },
            h('strong', null, (i + 1) + '. ' + status[t.status] + '　'), h('bdi', null, t.content)))
            : h('p', null, '現時点の一覧なし。新しいターンでもリセットされます。'),
          h('h3', null, 'Team · ' + (team.enabled ? '有効' : '無効（過去の割り当て）')),
          team.tasks.length ? team.tasks.map(t => h('p', { key: t.id },
            h('strong', null, t.id + ' v' + t.revision + ' · ' + status[t.status] + '　'), h('bdi', null, t.subject),
            h('small', null, '担当の記録：', h('bdi', null, t.owner ?? '未割当'),
              t.dependencies.length ? ' · 依存先：' + t.dependencies.join('、') : '',
              t.status === 'pending' && !t.ready ? ' · 依存待ち' : '')))
            : h('p', null, 'タスクなし'),
          h('h3', null, 'この会話への入力待ち・予定'),
          h('p', null, '承認 ' + p.approval + ' · 質問 ' + p.question + ' · その他 ' + p.other),
          h('p', null, 'この会話宛の有効な予定：' + (r.schedules === null ? '不明' : r.schedules + ' 件')),
          h('small', null, '照合時点の数です。各依頼と作業の対応、予定の内容・実行状況や成功は不明です。'));
      }
      function Review({ r, busy, confirm }) {
        const blank = { target: '', outcome: '', observation: '', evidence: '', currentVersion: '',
          evidenceVersion: '', correction: '', confirmed: null };
        const [f, edit] = React.useState(blank);
        const option = (value, text, disabled = false) => h('option', { key: value, value, disabled }, text);
        const change = (key, value) => edit({ ...f, confirmed: null, correction: '', [key]: value });
        const edition = (key, label) => h('label', null, label, h('input', {
          type: 'text', value: f[key], maxLength: 96, autoComplete: 'off', spellCheck: false,
          onChange: e => change(key, e.target.value),
        }));
        const field = (key, label, maxLength) => h('label', null, label, h('textarea', {
          value: f[key], rows: 2, autoComplete: 'off', maxLength, onChange: e => key === 'correction'
            ? edit({ ...f, correction: e.target.value }) : change(key, e.target.value),
        }));
        if (!r.goal && !r.todos.length) return h('p', null, 'Goal と Todo がどちらもないため、判定しません。');
        const items = targets(r), reason = blocked(r, items[f.target]);
        const needEvidence = decisive(f.outcome) && !reason;
        const key = needEvidence && plain(f.observation, 500) && comparison(r, f);
        const checked = !!key && f.confirmed === key;
        const problem = review(r, f);
        return h('fieldset', { disabled: busy }, h('legend', null, '自分で確認した所見'),
          h('small', null, '対象や所見を変えると入力を消去します。秘密や個人情報は入力しないでください。'),
          h('label', null, '対象', h('select', { 'aria-label': '対象', value: f.target, onChange: e =>
            edit({ ...blank, target: e.target.value === '' ? '' : Number(e.target.value) }) },
            option('', '対象を選択'), items.map((t, i) => option(i, t.ref + ' · ' + t.text.slice(0, 40))))),
          h('label', null, '所見', h('select', { 'aria-label': '所見', value: f.outcome, onChange: e =>
            edit({ ...blank, target: f.target, outcome: e.target.value }) },
            option('', '所見を選択'), Object.entries(labels).map(([k, label]) => option(k, label, decisive(k) && !!reason)))),
          reason && f.target !== '' && h('small', null, reason),
          field('observation', '判断理由・実際の状況', 500),
          needEvidence && h('small', null, '自分で調べた2つの版を入力します。例：v2、コミットID。外部の記録は取得しません。'),
          needEvidence && edition('currentVersion', '現行の成果物の版'),
          needEvidence && edition('evidenceVersion', '確認結果が対象にした版'),
          needEvidence && field('evidence', '確認した根拠（試験名・版など）', 200),
          needEvidence && h('label', null, h('input', { type: 'checkbox', checked, disabled: !key,
            onChange: e => edit({ ...f, correction: '', confirmed: e.target.checked ? key : null }) }),
            '受理だけでなく、この版の完了結果を自分で確認しました'),
          checked && f.outcome === 'drift' && field('correction', '修正案（送信しません）', 300),
          problem && h('small', null, problem),
          h('button', { type: 'button', disabled: !!problem || busy, onClick: () => confirm(f) }, '最新版と照合して表示'));
      }
      function Receipt({ r, f }) {
        const item = targets(r)[f.target];
        return h('aside', { 'aria-label': '手動照合結果' },
          h('h3', null, '本人の所見：' + labels[f.outcome]),
          h('p', null, item.ref + ' · ', h('bdi', null, item.text)),
          h('p', null, '理由：', h('bdi', null, f.observation)),
          f.currentVersion && h('p', null, '照合した版（本人入力）：', h('bdi', null, f.currentVersion)),
          !decisive(f.outcome) && h('small', null, '結果は未判定です。修正依頼はありません。'),
          f.evidence && h('p', null, '根拠：', h('bdi', null, f.evidence)),
          f.correction && h('p', null, '修正案：', h('bdi', null, f.correction)),
          h('small', null, 'この版を再照合した時点の本人の判断です。独立評価や達成の証明ではありません。'));
      }
      function install(ctx) {
        const rpc = ctx.remote[namespace], connection = ctx.connection.generation;
        function Page({ sessionId, signal, connectionId }) {
          const [view, show] = React.useState(null);
          const [busy, setBusy] = React.useState(false);
          const epoch = React.useRef(0), reading = React.useRef(false);
          const binding = ctx.sessions.binding(sessionId);
          const connected = () => !signal.aborted && isCurrentGeneration(connection, connectionId);
          const invalidate = React.useCallback(() => {
            epoch.current++;
            reading.current = false;
            show(old => old ? { kind: 'stale' } : null);
            setBusy(false);
          }, []);
          React.useEffect(() => {
            const unsubscribe = binding?.eventSource.subscribe(invalidate);
            return () => { epoch.current++; reading.current = false; unsubscribe?.(); };
          }, [binding, invalidate]);
          React.useEffect(() => {
            if (!view?.expires) return;
            const timer = setTimeout(invalidate, Math.max(0, view.expires - Date.now()));
            return () => clearTimeout(timer);
          }, [view, invalidate]);

          async function read(form) {
            if (reading.current || !binding || !connected()) return;
            const generation = ++epoch.current;
            const expires = form ? view.expires : Date.now() + 120000;
            reading.current = true;
            setBusy(true);
            if (!form) show(null);
            try {
              const visible = binding.session.getSnapshot();
              if (visible.openState !== 'open' || visible.removed || visible.subagent) throw Error();
              const last = binding.eventSource.getSnapshot().entries.findLast(e => e.type === 'event')?.event.seq;
              if (!seq(last)) throw Error();
              // No text from the form or the conversation goes into the request.
              const reply = await rpc.read(sessionId, last);
              if (!connected() || generation !== epoch.current) return;
              const r = reply.value;
              if (!reply.ok || !valid(r) || r.kind !== 'ready' || r.last !== last
                || binding !== ctx.sessions.binding(sessionId)) throw Error();
              if (Date.now() >= expires || (form && (r.seal !== view.report.seal || review(r, form)))) {
                show({ kind: 'stale' });
              } else show({ kind: 'ready', report: r, form, expires });
            } catch {
              if (connected() && generation === epoch.current) show({ kind: 'unknown' });
            } finally {
              if (connected() && generation === epoch.current) { reading.current = false; setBusy(false); }
            }
          }
          return h('section', { 'aria-label': title, className: 'tk-plan' },
            h('style', null, css), h('h2', null, title),
            h('p', null, '表示中の会話のみ · 手動レビュー'),
            h('small', null, '独立監視は行いません。自動予定・通知・Goal の変更・所見の保存はありません。再読込や会話更新、2分経過で所見を破棄します。'),
            h('button', { type: 'button', onClick: () => read(), disabled: busy || !binding }, busy ? '照合中…' : '現在のプランを読む'),
            view?.kind === 'unknown' && h('p', { role: 'status' }, '現在の版を照合できません。所見は表示しません。'),
            view?.kind === 'stale' && h('p', { role: 'status' }, '版の変更または期限切れです。所見を破棄しました。'),
            view?.kind === 'ready' && h(React.Fragment, null,
              h(Plan, { r: view.report }),
              view.form ? h(Receipt, { r: view.report, f: view.form })
                : h(Review, { r: view.report, busy, confirm: read }),
              h('button', { type: 'button', disabled: busy, onClick: () => show(null) }, '表示と入力を破棄')));
        }
        function Body({ useTabInfo, sessionId }) {
          const { tab } = useTabInfo();
          const connectionId = React.useSyncExternalStore(connection.subscribe, connection.getSnapshot)?.id;
          if (!tab.visible || tab.signal.aborted) return null;
          if (connectionId === undefined) return h('section', { 'aria-label': title, className: 'tk-plan' },
            h('style', null, css), h('h2', null, title),
            h('p', { role: 'status' }, '接続を確認できません。再接続後は現在のプランを読み直してください。'));
          // Never reuse a previous transport's opinion, input, or pending reply.
          return h(Page, { key: JSON.stringify([sessionId, tab.id, connectionId]),
            sessionId, signal: tab.signal, connectionId });
        }
        ctx.remoteAccess.whenAccess(namespace + '/read', function* () {
          const slot = 'sidebar.right.pane.tab';
          yield ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key: pkg }, Body));
          yield ctx.sidebarRightTabs.register({ id: pkg, kind: 'tobkiri-work-plan-review', title: () => title,
            guide: [{ id: 'open', order: 160, title: () => title, description: () => 'Goal・Todo・担当を同時に手動確認' }] });
        });
      }
      return { inject: ['remote'], async apply(ctx) {
        if (!ctx.remote.$host.isLoopback) return;
        await ctx.remote.$mount(wire);
        ctx.inject(['remote', 'remote.' + namespace, 'connection', 'remoteAccess', 'slots', 'sidebarRightTabs', 'sessions'], install);
      } };
    },
  });
})();
