(() => {
  const pkg = 'dsh-tobkiri-turn-usage-comparison', namespace = 'tobkiriTurnUsageComparison';
  const maxEvents = 4096, maxTurns = 32;
  const seq = n => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER;
  const session = id => typeof id === 'string' && id.length > 0 && id.length <= 256;
  const exact = (v, keys) => !!v && typeof v === 'object' && !Array.isArray(v)
    && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
  const dims = ['seconds', 'models', 'tools'];
  const names = { seconds: '経過の合計（秒）', models: 'モデルの確定記録', tools: 'ツールの要求記録' };
  const thresholds = v => exact(v, dims) && dims.every(k => seq(v[k]) && v[k] <= 999999999)
    && dims.some(k => v[k] > 0);
  const reasons = { completed: '通常終了', aborted: '取消', blocked: 'ブロック', error: 'エラー',
    'max-tokens': '出力トークン上限の記録', interrupted: '中断後に復元', open: '終了記録なし', other: 'その他・不明' };
  const causes = { user: 'ユーザー', parent: '親から', hook: 'フック', disposed: '破棄', legacy: '旧形式', other: '不明' };
  const counts = ['turn', 'first', 'last', 'steps', 'closed', 'messages', 'attempts', 'cut',
    'retryWait', 'retryEdge', 'tools', 'linked', 'skipped', 'uncertain', 'missing', 'noStart', 'peak', 'tokens', 'samples'];
  const member = (obj, key) => typeof key === 'string' && Object.hasOwn(obj, key);
  const sum = (rows, key) => rows.reduce((n, r) => n + (r[key] ?? 0), 0);
  const modelSummary = rows => 'メッセージ記録 ' + sum(rows, 'messages') + '（うち中断 ' + sum(rows, 'cut')
    + '）· メッセージを残さず終えた試行 ' + sum(rows, 'attempts');
  function valid(v) {
    if (['unknown', 'limit'].includes(v?.kind)) return exact(v, ['kind']);
    if (!exact(v, ['kind', 'rows', 'marks', 'limits']) || v.kind !== 'ready' || !thresholds(v.limits)
      || !exact(v.marks, dims) || !Array.isArray(v.rows) || !v.rows.length || v.rows.length > maxTurns) return false;
    const rows = v.rows;
    if (!rows.every((r, i) => exact(r, [...counts, 'reason', 'cancel', 'elapsed'])
      && counts.every(k => seq(r[k])) && r.turn > 0 && r.first <= r.last
      && (i === 0 || (r.turn === rows[i - 1].turn + 1 && r.first > rows[i - 1].last))
      && member(reasons, r.reason) && (r.reason !== 'open' || i === rows.length - 1)
      && (r.reason === 'aborted' ? member(causes, r.cancel) : r.cancel === null)
      && (r.elapsed === null || (seq(r.elapsed) && !['interrupted', 'open', 'other'].includes(r.reason)))
      && r.messages <= r.steps && r.closed <= r.steps && (r.reason === 'open' || r.closed === r.steps)
      && r.steps + r.closed + r.messages + r.attempts + r.tools + r.retryWait + r.retryEdge <= r.last - r.first
      && r.tools === r.linked + r.skipped + r.uncertain + r.missing && r.peak <= r.tools
      && r.cut <= r.messages && r.samples <= r.messages && (r.samples || r.tokens === 0))) return false;
    if (rows.at(-1).last - rows[0].first >= maxEvents || !seq(sum(rows, 'tokens')) || !seq(sum(rows, 'elapsed'))) return false;
    return dims.every(key => {
      let amount = 0;
      const target = v.limits[key] * (key === 'seconds' ? 1000 : 1);
      const reached = target && rows.find(r => {
        amount += key === 'seconds' ? r.elapsed ?? 0 : key === 'models' ? r.attempts + r.messages : r.tools;
        return amount >= target;
      });
      const at = v.marks[key];
      return reached ? seq(at) && at >= reached.first && at <= reached.last
        && (key !== 'seconds' || at === reached.last) : at === null;
    }) && JSON.stringify(v).length <= 32768;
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
    parameters: ['sessionId', 'first', 'last', 'cursor', 'limits'].map(name => ({
      source: 'json', name, wire: name, codec: codec(name, name === 'sessionId' ? session : name === 'limits' ? thresholds : seq),
    })),
  }] };

  // The selectors read only the turn markers in the already open Web binding.
  // A leading fragment without its start is never offered as a whole turn.
  function available(entries) {
    const events = entries.filter(x => x.type === 'event').map(x => x.event);
    const cursor = events.at(-1)?.seq;
    // Only the uninterrupted suffix through the current cursor is eligible.
    // Never bridge an unloaded gap just because turn numbers look plausible.
    let offset = events.length - 1;
    while (offset > 0 && events[offset - 1].seq + 1 === events[offset].seq) offset--;
    const choices = [];
    let current;
    for (const e of events.slice(offset)) {
      if (e.type === 'turn/start') current = { turn: e.data.turn, first: e.seq };
      if (current && e.type === 'turn/end') {
        if (current.turn === e.data.turn) choices.push({ ...current, last: e.seq });
        current = undefined;
      }
    }
    if (current) choices.push({ ...current, last: cursor });
    return { cursor, choices };
  }
  if (typeof window === 'undefined') { module.exports = { wire, valid, thresholds, seq, session, maxEvents, maxTurns, available, modelSummary }; return; }

  window.__ModuleLoader__.load({
    id: pkg,
    factory(require) {
      const React = require('react'), h = React.createElement;
      const title = '実行記録の比較';
      const css = [
        '.tk-usage{box-sizing:border-box;height:100%;overflow:auto;padding:16px;font:14px/1.6 system-ui;overflow-wrap:anywhere}',
        '.tk-usage :is(h2,h3,strong){font-weight:650;margin:8px 0}.tk-usage h2{font-size:17px}',
        '.tk-usage p{margin:6px 0}.tk-usage small{display:block;font-size:12px}',
        '.tk-usage button{display:block;font:inherit;border:0;color:white;background:#185853;border-radius:8px;padding:6px 10px;margin:12px 0;cursor:pointer}',
        '.tk-usage button:disabled{opacity:.55;cursor:default}.tk-usage :focus-visible{outline:2px solid Highlight}',
        '.tk-usage :is(article,fieldset){margin:14px 0;border:0;padding:0;border-top:1px solid GrayText;min-width:0}',
        '.tk-usage label{display:block;margin:6px 0}.tk-usage :is(input,select){display:block;box-sizing:border-box;width:100%;font:inherit;padding:4px;border:1px solid GrayText;border-radius:6px;background:Canvas;color:CanvasText}',
        '.tk-usage section{border-inline-start:3px solid GrayText;margin:12px 0;padding-inline-start:10px}',
        '.tk-usage legend{font-weight:650;padding:4px 6px}',
      ].join('\n');
      const duration = ms => ms === null ? '不明' : (ms / 1000).toLocaleString('ja-JP', { maximumFractionDigits: 3 }) + ' 秒';
      function Stats({ rows }) {
        const n = field => sum(rows, field);
        const measured = rows.filter(r => r.elapsed !== null).length;
        const models = n('attempts') + n('messages');
        return h(React.Fragment, null,
          h('p', null, '経過：' + duration(measured ? n('elapsed') : null) + '（計測 ' + measured + '/' + rows.length + '）'),
          h('p', null, 'モデル確定記録 ' + models + ' 件 · ツール要求記録 ' + n('tools') + ' 件'),
          h('small', null, 'ステップ境界：開始 ' + n('steps') + ' / 終了 ' + n('closed')),
          h('small', null, modelSummary(rows)),
          h('small', null, '再試行：待機 ' + n('retryWait') + ' / 待機通過 ' + n('retryEdge') + '（実送信は不明）'),
          h('small', null, '要求の内訳：結果記録 ' + n('linked') + ' · 送出前取消 ' + n('skipped')
            + ' · 結果不明の補完 ' + n('uncertain') + ' · 結果記録なし ' + n('missing')),
          h('small', null, '別枠：開始記録なしの補完 ' + n('noStart') + ' · 結果待ち記録の最大重複 ' + Math.max(...rows.map(r => r.peak))),
          h('small', null, '確認できたトークン：' + (n('samples') ? n('tokens').toLocaleString('ja-JP') : '不明')
            + '（総量の記録 ' + n('samples') + '/' + models + '）'));
      }
      function Report({ r }) {
        if (r.kind !== 'ready') return h('p', { role: 'status' }, r.kind === 'limit' ? '範囲が大きすぎます。短い範囲を選んでください。'
          : '連続した記録を確認できません。現在の範囲を選び直してください。');
        const { rows, marks, limits } = r;
        return h('article', null,
          h('h3', null, 'ターン ' + rows[0].turn + '〜' + rows.at(-1).turn + ' · 観測分'),
          h('small', null, '失敗した試行や送出前に取り消された要求も記録に含みます。実行済み・課金済みの件数ではありません。'),
          h(Stats, { rows }),
          h('small', null, 'メッセージ記録があっても本文が空の場合があります。記録がなくても途中の出力はあり得ます。'),
          h('h3', null, '目安への初回到達記録'),
          dims.filter(k => limits[k]).map(k => {
            const at = marks[k], row = rows.find(t => t.first <= at && t.last >= at);
            return h('p', { key: k }, names[k] + ' ' + limits[k] + '：',
              at === null ? '観測分では確認できず' : 'ターン ' + row.turn + ' · #' + at);
          }),
          h('small', null, '時間は計測可能なターンの記録を合計し、終了記録で比較します。実際の到達時刻や停止理由ではなく、未到達でも安全は保証されません。'),
          h('h3', null, '公式の終了記録と内訳'),
          rows.map(row => h('section', { key: row.first },
            h('strong', null, 'ターン ' + row.turn + '：' + reasons[row.reason] + (row.cancel ? '（' + causes[row.cancel] + '）' : '')),
            h('small', null, '#' + row.first + '〜#' + row.last),
            h(Stats, { rows: [row] }))),
          h('small', null, '通常終了や結果記録は成功・達成の証拠ではありません。中断の補完、終了未記録、時計の逆行は経過不明です。'));
      }
      function install(ctx) {
        const rpc = ctx.remote[namespace], connection = ctx.connection.generation;
        const getConnectionId = () => connection.getSnapshot()?.id;
        function Page({ sessionId, signal }) {
          const binding = ctx.sessions.binding(sessionId);
          const [range, select] = React.useState(null), [from, setFrom] = React.useState(''), [to, setTo] = React.useState('');
          const [values, change] = React.useState({ seconds: '', tools: '', models: '' });
          const [busy, setBusy] = React.useState(false), [report, show] = React.useState(null);
          const generation = React.useRef(0), reading = React.useRef(false);
          const reset = React.useCallback(() => {
            generation.current++;
            reading.current = false;
            setBusy(false);
            select(old => old ? { stale: true } : null);
            setFrom(''); setTo(''); show(null);
          }, []);
          // The official store withdraws the generation at loss, not just at the next ready.
          const subscribeConnection = React.useCallback(notify => connection.subscribe(() => {
            reset();
            notify();
          }), [reset]);
          const connectionId = React.useSyncExternalStore(subscribeConnection, getConnectionId);
          const connected = connectionId !== undefined;
          const sameConnection = () => connected && getConnectionId() === connectionId;
          React.useEffect(() => {
            const unsubscribe = binding?.eventSource.subscribe(reset);
            return () => { generation.current++; reading.current = false; unsubscribe?.(); };
          }, [binding, reset]);

          function scope() {
            const s = binding.session.getSnapshot();
            if (s.openState !== 'open' || s.removed || s.subagent || signal.aborted || binding !== ctx.sessions.binding(sessionId)) throw Error();
            return available(binding.eventSource.getSnapshot().entries);
          }
          function choose() {
            if (!sameConnection() || signal.aborted) return;
            reset();
            try { select({ ...scope(), connectionId }); } catch { select({ stale: true }); }
          }
          const currentRange = connected && range?.connectionId === connectionId ? range : null;
          const choices = currentRange?.choices ?? [];
          const start = from === '' ? null : choices[Number(from)];
          const end = to === '' ? null : choices[Number(to)];
          const limits = Object.fromEntries(dims.map(k => [k, values[k] === '' ? 0
            : /^[1-9][0-9]{0,8}$/.test(values[k]) ? Number(values[k]) : NaN]));
          const tooLarge = start && end && (end.last - start.first >= maxEvents || end.turn - start.turn >= maxTurns);
          const ok = start && end && start.first <= end.last && !tooLarge && thresholds(limits);
          async function read() {
            if (reading.current || !ok || signal.aborted || !sameConnection()) return;
            const epoch = ++generation.current;
            reading.current = true;
            setBusy(true);
            show(null);
            try {
              if (scope().cursor !== currentRange.cursor) throw Error();
              const reply = await rpc.read(sessionId, start.first, end.last, currentRange.cursor, limits);
              if (signal.aborted || epoch !== generation.current || !sameConnection()) return;
              const r = reply.value;
              if (!reply.ok || !valid(r) || scope().cursor !== currentRange.cursor) throw Error();
              if (r.kind === 'ready' && (r.rows[0].first !== start.first || r.rows[0].turn !== start.turn
                || r.rows.at(-1).last !== end.last || r.rows.at(-1).turn !== end.turn
                || dims.some(k => limits[k] !== r.limits[k]))) throw Error();
              show(r);
            } catch { if (!signal.aborted && epoch === generation.current && sameConnection()) show({ kind: 'unknown' }); }
            finally { if (epoch === generation.current) { reading.current = false; setBusy(false); } }
          }
          function picker(label, value, set, first) {
            return h('label', null, label, h('select', { 'aria-label': label, value,
              onChange: e => { show(null); set(e.target.value); if (first) setTo(''); } },
              h('option', { value: '' }, '選択してください'),
              choices.map((c, i) => h('option', { key: c.first, value: i, disabled: !first && (!start || c.first < start.first) },
                'ターン ' + c.turn + ' · #' + c.first + '〜#' + c.last))));
          }
          return h('section', { className: 'tk-usage', 'aria-label': title },
            h('style', null, css), h('h2', null, title),
            h('p', null, 'この会話で選んだ連続ターンのみ。比較の目安は予算の設定・実行の停止には使いません。'),
            h('small', null, '子・別ルート・内部再試行や実行中の消費は不明です。実際の並列数、送信数、料金は算出しません。'),
            h('button', { type: 'button', disabled: busy || !binding || !connected, onClick: choose }, '表示中の履歴から選ぶ'),
            (!connected || (range && !currentRange)) && h('p', { role: 'status' }, connected
              ? '履歴か接続が変わりました。選び直してください。' : '接続を確認できません。復旧後に履歴を選び直してください。'),
            currentRange && !choices.length && h('p', { role: 'status' }, '読み込まれた履歴に開始記録がありません。'),
            choices.length > 0 && h('fieldset', { disabled: busy },
              h('legend', null, '比較範囲'),
              picker('開始ターン', from, setFrom, true), picker('終了ターン', to, setTo, false),
              h('p', null, '比較の目安（1項目以上・正の整数）'),
              dims.map(k => h('label', { key: k }, names[k],
                h('input', { inputMode: 'numeric', autoComplete: 'off', maxLength: 9, value: values[k],
                  onChange: e => { show(null); change({ ...values, [k]: e.target.value }); } }))),
              h('small', null, '空欄は比較しません。目安は保存しません。最大32ターン、4,096件の記録まで。'),
              tooLarge && h('p', null, '比較範囲を短くしてください。'),
              h('button', { type: 'button', disabled: !ok || busy, onClick: read }, busy ? '照合中…' : '選択した範囲を比較')),
            currentRange && report && h(Report, { r: report }));
        }
        function Body({ useTabInfo, sessionId }) {
          const { tab } = useTabInfo();
          return !tab.visible || tab.signal.aborted ? null
            : h(Page, { key: JSON.stringify([sessionId, tab.id]), sessionId, signal: tab.signal });
        }
        ctx.remoteAccess.whenAccess(namespace + '/read', function* () {
          const slot = 'sidebar.right.pane.tab';
          yield ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key: pkg }, Body));
          yield ctx.sidebarRightTabs.register({ id: pkg, kind: 'tobkiri-turn-usage-comparison', title: () => title,
            guide: [{ id: 'open', order: 760, title: () => title, description: () => '複数ターンの経過・呼び出し記録を比較' }] });
        });
      }
      return { inject: ['remote'], async apply(ctx) {
        if (!ctx.remote.$host.isLoopback) return;
        await ctx.remote.$mount(wire);
        ctx.inject(['connection', 'remote', 'remote.' + namespace, 'remoteAccess', 'slots', 'sidebarRightTabs', 'sessions'], install);
      } };
    },
  });
})();
