(() => {
  const pkg = 'dsh-tobkiri-compaction-handoff', namespace = 'tobkiriCompactionHandoff';
  const maxEntries = 8192, maxRows = 32;
  const session = id => typeof id === 'string' && id.length > 0 && id.length <= 256;
  const seq = n => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER;
  const exact = (v, keys) => !!v && typeof v === 'object' && !Array.isArray(v)
    && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
  const empty = ['unknown', 'incomplete', 'failed', 'limit', 'absent', 'stale'];
  // Distinct log events cannot occupy the same sequence. A repaired result
  // from before the cut can also be the original of a pruned output.
  function occurrences(report) {
    const used = new Set([report.start, report.summary, report.summary + 1, report.end]);
    const repaired = new Set();
    let previous = -1;
    for (const row of report.rows) {
      if (!row || row.at <= previous || used.has(row.at) || used.has(row.later)) return false;
      previous = row.at;
      used.add(row.at);
      if (row.later !== null) used.add(row.later);
      if (row.kind === 'recovery') repaired.add(row.later);
    }
    for (const link of report.pruned) {
      if (!link || used.has(link.marker) || used.has(link.replacement) ||
          (used.has(link.source) && !repaired.delete(link.source))) return false;
      used.add(link.source);
      used.add(link.marker);
      used.add(link.replacement);
    }
    return true;
  }
  function valid(v) {
    if (empty.includes(v?.kind)) return exact(v, ['kind']);
    if (!exact(v, ['kind', 'version', 'first', 'last', 'start', 'summary', 'end', 'count',
      'partial', 'pending', 'rows', 'pruned'])) return false;
    return v.kind === 'ready' && v.version === 1 && typeof v.partial === 'boolean'
      && (v.pending === null || (seq(v.pending) && v.pending <= maxEntries))
      && [v.first, v.last, v.start, v.summary, v.end, v.count].every(seq)
      && v.count > 0 && v.count <= maxEntries && v.count <= v.start && v.last - v.first < maxEntries
      && (v.first === 0 || v.partial)
      && v.first <= v.start && v.start < v.summary && v.summary + 1 < v.end && v.end <= v.last
      && Array.isArray(v.rows) && Array.isArray(v.pruned) && v.rows.length + v.pruned.length <= maxRows
      && v.pruned.length <= v.count
      && v.rows.every(r => exact(r, ['kind', 'at', 'later']) && ['tool', 'recovery', 'approval'].includes(r.kind)
        && (r.kind !== 'recovery' || r.later !== null)
        && seq(r.at) && v.first <= r.at && r.at < v.end
        && (r.later === null || (seq(r.later) && r.later > r.at && r.later <= v.last
          && (r.kind === 'recovery' || r.later > v.start))))
      && v.pruned.every(p => exact(p, ['source', 'marker', 'replacement'])
        && [p.source, p.marker, p.replacement].every(seq) && p.source >= v.first
        && p.source < p.marker && p.marker + 1 === p.replacement && p.replacement < v.start)
      && occurrences(v) && JSON.stringify(v).length <= 4096;
  }
  function codec(name, check) {
    return { mode: 'strict', typeSymbol: pkg + '#' + name, create: () => ({ parse(value) {
      if (!check(value)) throw Error('Invalid handoff ' + name);
      return value;
    } }) };
  }
  const wire = { package: pkg, descriptors: [{
    id: pkg + '#' + namespace + '/read', namespace, method: 'read', service: namespace,
    invocation: { kind: 'direct' }, result: codec('report', valid),
    parameters: ['sessionId', 'first', 'last'].map(name => ({
      source: 'json', name, wire: name, codec: codec(name, name === 'sessionId' ? session : seq),
    })),
  }] };
  if (typeof window === 'undefined') { module.exports = { wire, seq, session, valid, maxEntries, maxRows }; return; }

  window.__ModuleLoader__.load({
    id: pkg,
    factory(require) {
      const React = require('react'), h = React.createElement;
      const title = '圧縮前後の引継ぎ';
      const messages = {
        absent: '読込済みの範囲に圧縮の記録はありません。範囲外は不明です。',
        incomplete: '直近の圧縮は終了記録がなく、結果は不明です。',
        failed: '直近の圧縮に失敗の記録があります。前回の状態では代用しません。',
        unknown: '照合できないため不明です。元の会話で確認してください。',
        limit: '照合上限を超えたため不明です。部分的な判定は行いません。',
        stale: '表示が変わったか、照合期限が切れました。必要なときに読み直してください。',
      };
      const css = [
        '.tk-compaction{box-sizing:border-box;height:100%;overflow:auto;padding:16px;font:14px/1.6 system-ui;overflow-wrap:anywhere}',
        '.tk-compaction :is(h2,h3,strong){font-weight:650;margin:8px 0}.tk-compaction h2{font-size:17px}',
        '.tk-compaction :is(p,li){margin:6px 0}.tk-compaction small{display:block;font-size:12px}',
        '.tk-compaction button{display:block;font:inherit;border:0;color:white;background:#185853;border-radius:8px;padding:6px 10px;margin:12px 0;cursor:pointer}',
        '.tk-compaction button:disabled{opacity:.6;cursor:default}.tk-compaction :focus-visible{outline:2px solid Highlight}',
        '.tk-compaction article{border-top:1px solid GrayText;margin:12px 0;padding-top:8px}',
      ].join('\n');
      function Report({ report: r }) {
        if (r.kind !== 'ready') return h('p', { role: 'status' }, messages[r.kind]);
        return h('article', null,
          h('h3', null, '圧縮 #' + r.start + ' → 要約 #' + r.summary + ' → 終了 #' + r.end),
          h('small', null, '引継ぎ v1 · 対象 ' + r.count + ' 件 · 照合範囲 #' + r.first + '〜#' + r.last),
          r.partial && h('p', null, '一部の記録だけを照合。前の履歴・参照が欠けた項目は不明です。'),
          h('h3', null, '圧縮時に結果や決定が不明だった項目'),
          r.rows.length ? r.rows.map(row => {
            const tool = row.kind !== 'approval';
            const label = tool ? 'ツール' : '承認要求';
            const item = tool ? '結果' : '決定';
            return h('p', { key: row.at },
              h('strong', null, label + ' #' + row.at),
              h('small', null, (row.at < r.start ? '開始時点' : '圧縮中に発生') + '：' + item + 'を未確認'),
              row.kind === 'recovery' ? '中断時の補完記録 #' + row.later + '。実行結果は不明です。'
                : row.later === null ? item + '記録は未確認。現在の個別状態は不明です。'
                : (row.later < r.end ? '圧縮中' : '圧縮後') + 'に' + item + '記録 #' + row.later);
          }) : h('p', null, r.partial ? '照合できた項目はありません。未確認項目の有無は不明です。'
            : 'この範囲で該当する参照はありません。'),
          h('h3', null, '要約に含まれた省略出力'),
          r.pruned.length ? r.pruned.map(p => h('p', { key: p.marker },
            '元の結果 #' + p.source + ' → 省略 #' + p.marker + ' → 置換 #' + p.replacement))
            : h('p', null, '省略元まで照合できた参照はありません。'),
          h('h3', null, '照合時点の Host'),
          h('p', null, 'この会話の転送済み承認待ち：' + (r.pending === null ? '不明' : r.pending + ' 件')),
          h('small', null, '個別の要求との対応・実行継続・成功・現在の権限は不明です。承認や実行の根拠にはできません。'));
      }
      function install(ctx) {
        const rpc = ctx.remote[namespace], resets = new Set();
        // connection/reset announces establishment, not loss. A retained
        // history window can outlive the connection that produced the card.
        const connection = ctx.connection.generation;
        const currentId = () => connection.getSnapshot()?.id;
        const subscribe = notify => connection.subscribe(notify);
        ctx.on('connection/reset', () => { for (const reset of resets) reset(); });
        function windowOf(binding) {
          const visible = binding.session.getSnapshot();
          if (visible.openState !== 'open' || visible.removed || visible.subagent) throw Error();
          // Only window boundaries leave the already-open Client binding.
          const { entries } = binding.eventSource.getSnapshot();
          const first = entries.find(e => e.type === 'event')?.event.seq;
          const last = entries.findLast(e => e.type === 'event')?.event.seq;
          if (!seq(first) || !seq(last) || first > last) throw Error();
          return { first, last };
        }
        function Page({ sessionId, signal, connectionId }) {
          const [report, show] = React.useState(null);
          const [busy, setBusy] = React.useState(false);
          const generation = React.useRef(0);
          const active = React.useRef(false);
          const expires = React.useRef(0);
          const binding = ctx.sessions.binding(sessionId);
          React.useLayoutEffect(() => {
            function reset() {
              generation.current++;
              active.current = false;
              show(null);
              setBusy(false);
            }
            // Replacing a binding under the same session ID must discard
            // both a visible report and any in-flight read of the old one.
            reset();
            resets.add(reset);
            const unsubscribe = binding?.eventSource.subscribe(() => {
              generation.current++;
              active.current = false;
              setBusy(false);
              show(value => value ? { kind: 'stale' } : null);
            });
            return () => { generation.current++; resets.delete(reset); unsubscribe?.(); };
          }, [binding, signal]);
          React.useEffect(() => {
            if (!report || report.kind === 'stale') return;
            const timer = setTimeout(() => show({ kind: 'stale' }), Math.max(0, expires.current - Date.now()));
            return () => clearTimeout(timer);
          }, [report]);

          async function read() {
            if (!binding || active.current || signal.aborted || currentId() !== connectionId) return;
            const epoch = ++generation.current;
            const current = () => !signal.aborted && epoch === generation.current && currentId() === connectionId;
            active.current = true;
            expires.current = Date.now() + 60000;
            show(null);
            setBusy(true);
            try {
              const { first, last } = windowOf(binding);
              const reply = await rpc.read(sessionId, first, last);
              if (!current()) return;
              if (binding !== ctx.sessions.binding(sessionId)) throw Error();
              const now = windowOf(binding);
              if (!reply.ok || !valid(reply.value) || now.first !== first || now.last !== last ||
                  (reply.value.kind === 'ready' && (reply.value.first !== first || reply.value.last !== last))) throw Error();
              if (current()) {
                show(Date.now() >= expires.current ? { kind: 'stale' } : reply.value);
              }
            } catch {
              if (current()) show({ kind: 'unknown' });
            } finally {
              if (current()) { active.current = false; setBusy(false); }
            }
          }
          return h('section', { 'aria-label': title, className: 'tk-compaction' },
            h('style', null, css), h('h2', null, title),
            h('p', null, '表示中の会話で、最後の圧縮とその後の記録を照合します。'),
            h('small', null, '本文を転記せず、参照番号のみを使います。再実行・承認・追加保存はありません。表示は60秒で失効します。'),
            h('button', { type: 'button', disabled: busy || !binding, onClick: read }, busy ? '照合中…' : '圧縮記録を照合'),
            report && h(Report, { report }));
        }
        function Body({ useTabInfo, sessionId }) {
          const { tab } = useTabInfo();
          const connectionId = React.useSyncExternalStore(subscribe, currentId);
          if (!tab.visible || tab.signal.aborted) return null;
          if (!seq(connectionId)) return h('p', { role: 'status' }, '接続を確認できません。再接続後に照合してください。');
          return h(Page, { key: JSON.stringify([sessionId, tab.id, connectionId]),
            sessionId, signal: tab.signal, connectionId });
        }
        ctx.remoteAccess.whenAccess(namespace + '/read', function* () {
          const slot = 'sidebar.right.pane.tab';
          yield ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key: pkg }, Body));
          yield ctx.sidebarRightTabs.register({ id: pkg, kind: 'tobkiri-compaction-handoff', title: () => title,
            guide: [{ id: 'open', order: 950, title: () => title, description: () => '圧縮時点の未記録と出力の参照を照合' }] });
        });
      }
      return { inject: ['remote'], async apply(ctx) {
        if (!ctx.remote.$host.isLoopback) return;
        await ctx.remote.$mount(wire);
        ctx.inject(['remote', 'remote.' + namespace, 'remoteAccess', 'slots', 'sidebarRightTabs', 'sessions', 'connection'], install);
      } };
    },
  });
})();
