// The Host imports the same wire validators and deterministic projection. No
// JS, template, URL or command inside a checkpoint is ever evaluated.
(() => {
  const pkg = 'dsh-tobkiri-phase-review-runs';
  const namespace = 'tobkiriPhaseReviewRuns';
  const phases = ['objective', 'means', 'plan', 'creation', 'review'];
  const titles = ['目標の具体化', '手段の確認', '計画', '制作', 'レビュー'];
  const uuid = x => typeof x === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
  const number = x => Number.isSafeInteger(x) && x >= 0;
  const units = x => x === null || (number(x) && x <= 1e10);
  const bounded = (x, max) => typeof x === 'string' && x.length <= max
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(x);
  const text = (x, max) => bounded(x, max) && !!x.trim();
  const identity = x => text(x, 256) && !/[\r\n\t]/.test(x);
  const exact = (o, keys) => o && typeof o === 'object' && !Array.isArray(o)
    && Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k));

  // A completed bad payload is data, not a missing attempt. Store it verbatim.
  function wellFormed(value) {
    try {
      const parsed = JSON.parse(value);
      return exact(parsed, ['summary']) && text(parsed.summary, 4096);
    } catch { return false; }
  }
  function entry(e) {
    if (!uuid(e?.id) || !phases.includes(e.phase)) return false;
    if (e.kind === 'cancel') return exact(e, ['id', 'phase', 'kind']);
    if (e.kind === 'repair') return exact(e, ['id', 'phase', 'kind', 'target', 'output'])
      && uuid(e.target) && text(e.output, 4096);
    return exact(e, ['id', 'phase', 'kind', 'input', 'output', 'tokens', 'microUsd'])
      && ['manual', 'returned', 'failed', 'unknown'].includes(e.kind)
      && text(e.input, 2048) && (e.kind === 'returned' ? bounded : text)(e.output, 4096)
      && units(e.tokens) && units(e.microUsd);
  }

  // No client-supplied status, next step or usage aggregate is authoritative.
  function project(run) {
    if (!exact(run, ['id', 'sessionId', 'workspaceId', 'goal', 'events'])
      || !uuid(run.id) || !identity(run.sessionId) || !identity(run.workspaceId) || !text(run.goal, 320)
      || !Array.isArray(run.events) || run.events.length > 16) return null;
    const seen = new Set([run.id]);
    const usage = { attempts: 0, tokens: 0, microUsd: 0, unknownTokens: 0, unknownCosts: 0 };
    let state = 'ready', index = 0, last;
    for (const e of run.events) {
      if (!entry(e) || seen.has(e.id) || e.phase !== phases[index]
        || ['cancelled', 'unknown', 'complete'].includes(state)) return null;
      seen.add(e.id);
      if (e.kind === 'cancel') {
        state = 'cancelled';
      } else if (e.kind === 'repair') {
        if (state !== 'repair' || e.target !== last.id) return null;
        index++;
        state = 'ready';
      } else {
        if (state === 'repair') return null;
        usage.attempts++;
        if (e.tokens === null) usage.unknownTokens++; else usage.tokens += e.tokens;
        if (e.microUsd === null) usage.unknownCosts++; else usage.microUsd += e.microUsd;
        if (e.kind === 'unknown' || e.kind === 'failed') state = e.kind;
        else if (e.kind === 'returned' && !wellFormed(e.output)) state = 'repair';
        else { index++; state = 'ready'; }
      }
      if (index === phases.length) state = 'complete';
      last = e;
    }
    const revision = run.events.length;
    return { index, revision, state, usage,
      blocked: ['unknown', 'cancelled', 'complete'].includes(state) || revision === 16 };
  }

  function codec(name, valid) {
    return { mode: 'strict', typeSymbol: pkg + '#' + name, create: () => ({ parse(value) {
      if (!valid(value)) throw Error('Invalid phase review ' + name);
      return value;
    } }) };
  }
  const fields = { sessionId: identity, runId: uuid, goal: v => text(v, 320), revision: number, entry, expires: number };
  const record = codec('record', project);
  const catalog = codec('catalog', rows => Array.isArray(rows) && rows.length <= 24 && rows.every(r =>
    exact(r, ['id', 'goal']) && uuid(r.id) && text(r.goal, 320)));
  const endpoint = (method, names, result = record) => ({
    id: pkg + '#' + namespace + '/' + method, namespace, method, service: namespace,
    invocation: { kind: 'direct' }, result,
    parameters: names.map(name => ({ source: 'json', name, wire: name, codec: codec(name, fields[name]) })),
  });
  const wire = { package: pkg, descriptors: [
    endpoint('list', ['sessionId'], catalog),
    endpoint('restore', ['sessionId', 'runId']),
    endpoint('begin', ['sessionId', 'runId', 'goal', 'expires']),
    endpoint('append', ['sessionId', 'runId', 'revision', 'entry', 'expires']),
  ] };
  if (typeof window === 'undefined') { module.exports = { wire, project, fields }; return; }

  window.__ModuleLoader__.load({
    id: pkg,
    factory(require) {
      const React = require('react');
      const h = React.createElement;
      const title = '段階ごとの検討';
      const css = [
        '.tk-phase-review{height:100%;overflow:auto;box-sizing:border-box;padding:16px;font:14px/1.6 system-ui;overflow-wrap:anywhere}',
        '.tk-phase-review :is(h2,h3,strong){font-weight:650;margin:8px 0}',
        '.tk-phase-review h2{font-size:17px}.tk-phase-review p{margin:6px 0}',
        '.tk-phase-review :is(input,textarea,select,button){display:block;font:inherit;color:inherit;background:transparent;border:1px solid GrayText;border-radius:8px;padding:6px 10px;margin:5px 0;max-width:100%;box-sizing:border-box}',
        '.tk-phase-review :is(input,textarea,select){width:100%}.tk-phase-review textarea{resize:vertical}',
        '.tk-phase-review button{cursor:pointer}.tk-phase-review .primary{color:white;background:#175b57}',
        '.tk-phase-review button:disabled{opacity:.5;cursor:default}.tk-phase-review :focus-visible{outline:2px solid Highlight}',
        '.tk-phase-review article,.tk-phase-review details{border-top:1px solid GrayText;margin:12px 0;padding-top:8px}',
        '.tk-phase-review small{display:block;opacity:.85;font-size:12px}.tk-phase-review pre{white-space:pre-wrap;font:inherit}',
        '.tk-phase-review summary{cursor:pointer}.tk-phase-review label{display:block;margin-block:10px}',
      ].join('\n');
      const labels = { manual: '手動メモ', returned: '受取済みの回答（JSON）', failed: '失敗',
        unknown: '実行結果が不明', repair: '本人が補正', cancel: '中止' };
      const unitsText = n => n === null ? '不明' : String(n);
      const money = n => n === null ? '不明' : '$' + (n / 1e6).toFixed(6);
      const total = (count, value, gaps, display) => !count ? '未記録'
        : count === gaps ? '不明 ' + gaps + ' 件' : display(value) + (gaps ? ' ＋ 不明 ' + gaps + ' 件' : '');
      function display(e) {
        return e.kind === 'returned' && !wellFormed(e.output) ? '受取済み・形式不正' : labels[e.kind];
      }
      function nextLabel(p) {
        if (p.state === 'complete') return '全段階を記録済み（成果は未検証）';
        if (p.state === 'cancelled') return '中止済み。以後の記録はできません。';
        if (p.state === 'unknown') return '確認待ち。実行結果が不明なため、先に進めません。';
        if (p.blocked) return '記録上限。続行できません。';
        return ({ ready: '次の段階：', repair: '修正待ち：', failed: '失敗・再記録待ち：' })[p.state] + titles[p.index];
      }
      function button(label, onClick, disabled, primary = false) {
        return h('button', { type: 'button', onClick, disabled, className: primary ? 'primary' : undefined }, label);
      }
      function Transcript({ run, p }) {
        const u = p.usage;
        return h('article', null,
          h('h3', null, run.goal),
          h('small', null, 'Run ID: ' + run.id + ' · 版 ' + p.revision),
          h('p', null, '確定済み ' + p.index + ' / ' + phases.length + ' · ', h('strong', null, nextLabel(p))),
          h('p', null, '既知の使用量（自己申告）',
            h('small', null, 'トークン ' + total(u.attempts, u.tokens, u.unknownTokens, String) +
              ' / 費用 ' + total(u.attempts, u.microUsd, u.unknownCosts, money))),
          ...run.events.map((e, i) => h('details', { key: e.id },
            h('summary', null, (i + 1) + '. ' + titles[phases.indexOf(e.phase)] + ' · ' + display(e)),
            h('small', null, '段階 ID: ' + e.phase + ' / 受付番号: ' + e.id),
            e.target && h('small', null, '補正元: ' + e.target),
            e.input && h('pre', null, '入力：' + e.input),
            e.output !== undefined && h('pre', null, '記録：' + (e.output || '（空の原文）')),
            e.input && h('small', null, 'トークン ' + unitsText(e.tokens) + ' / 費用 ' + money(e.microUsd)))));
      }
      function Editor({ run, p, submit, busy }) {
        const [draft, set] = React.useState({ kind: 'manual', input: '', output: '', tokens: '', microUsd: '' });
        const [cancel, confirm] = React.useState(false);
        const fixing = p.state === 'repair';
        const update = k => e => set({ ...draft, [k]: e.target.value });
        const field = (k, label, props) => h('label', null, label, h(props.rows ? 'textarea' : 'input', {
          ...props, value: draft[k], onChange: update(k), disabled: busy, spellCheck: false, autoComplete: 'off',
        }));
        const count = s => !s ? null : /^\d+$/.test(s) ? Number(s) : NaN;
        const phase = phases[p.index];
        const event = fixing ? { kind: 'repair', target: run.events.at(-1).id, output: draft.output, phase }
          : { ...draft, phase, tokens: count(draft.tokens), microUsd: count(draft.microUsd) };
        const ok = entry({ ...event, id: run.id });
        const action = fixing ? '補正だけを保存' : event.kind === 'unknown' ? '結果不明として保留'
          : event.kind === 'failed' ? '失敗を記録' : event.kind === 'returned' && !wellFormed(draft.output)
            ? '原文を修正待ちとして保存' : 'この一段階だけ記録して進む';
        return h('article', null,
          h('h3', null, titles[p.index]),
          fixing && h('p', null, '先の回答と使用量は残ります。再実行せず、自分の言葉で補正してください。'),
          !fixing && field('input', 'この段階の入力', { rows: 2 }),
          !fixing && h('label', null, '記録する結果',
            h('select', { value: draft.kind, disabled: busy, onChange: e => set({ ...draft, kind: e.target.value, output: '' }) },
              ...['manual', 'returned', 'failed', 'unknown'].map(k => h('option', { value: k, key: k }, labels[k])))),
          field('output', fixing ? '補正内容' : draft.kind === 'returned' ? '受取原文' : '内容・理由', { rows: 3 }),
          (!bounded(draft.output, 4096) || !bounded(draft.input, 2048)) &&
            h('p', { role: 'alert' }, '入力は2,048、結果は4,096文字以内。制御文字は記録できません。'),
          draft.kind === 'returned' && h('p', null, '{"summary":"要約"} の形式に合わない原文は、修正待ちとして保存します。'),
          draft.kind === 'unknown' && h('p', null, '未確定な試行は保留され、この Run では以後の記録を停止します。'),
          !fixing && h('small', null, '空欄は不明。0 はゼロと確認できた時だけ。'),
          !fixing && field('tokens', 'トークン数', { inputMode: 'numeric' }),
          !fixing && field('microUsd', '費用（百万分の1米ドル）', { inputMode: 'numeric' }),
          (!units(event.tokens ?? null) || !units(event.microUsd ?? null)) &&
            h('small', { role: 'alert' }, '使用量は0～100億の整数か空欄にしてください。'),
          button(action, () => submit(event), busy || !ok || cancel, true),
          !cancel ? button('検討を中止…', () => confirm(true), busy)
            : h('div', null, '未保存の入力を捨て、この Run を終了します。元には戻せません。',
              button('戻る', () => confirm(false), busy),
              button('中止を確定', () => submit({ kind: 'cancel', phase }), busy)));
      }

      function install(ctx) {
        const rpc = ctx.remote[namespace];
        const connection = ctx.connection.generation;
        // Restoring a sidebar tab can reuse its ID, but not its AbortSignal.
        const tabLives = new WeakMap();
        let nextLife = 0;
        const resets = new Set();
        ctx.on('connection/reset', () => { for (const reset of resets) reset(); });
        // Entries have only primitive fields. A receipt in a different slot,
        // or one with different content (including null vs 0), is not a match.
        const matches = (expected, actual) => !!actual && exact(actual, Object.keys(expected)) &&
          Object.keys(expected).every(k => expected[k] === actual[k]);
        function Page({ sessionId, signal, channel }) {
          const [goal, setGoal] = React.useState('');
          const [view, setView] = React.useState({});
          const latest = React.useRef(view), known = React.useRef(new Map());
          const mounted = React.useRef(false);
          function show(next) { latest.current = next; setView(next); }
          const generation = React.useRef(0);
          const locked = React.useRef(false);
          const { run, busy, pending } = view;
          const receipt = pending?.expected.receipt;
          const p = run && project(run);
          const live = () => mounted.current && !signal.aborted && connection.getSnapshot()?.id === channel;
          React.useLayoutEffect(() => {
            mounted.current = true;
            function reset() { generation.current++; locked.current = false; known.current.clear(); }
            function clear() { reset(); setGoal(''); show({}); }
            resets.add(clear);
            return () => { mounted.current = false; resets.delete(clear); reset(); };
          }, [signal]);

          // No request on mount or reconnect. A failure invalidates all stale
          // actions, leaving only explicit read-back or a new list request.
          async function request(method, args, expected = {}) {
            if (!live() || locked.current || latest.current !== view || busy) return;
            if (receipt && (method !== 'restore' || args[0] !== pending.id || expected !== pending.expected)) return;
            const epoch = ++generation.current;
            locked.current = true;
            show({ ...view, busy: true, error: false });
            try {
              const reply = await rpc[method](sessionId, ...args);
              if (!live() || epoch !== generation.current) return;
              if (!reply.ok) throw Error();
              const value = reply.value;
              if (method === 'list') {
                if (value.some(row => known.current.has(row.id) && known.current.get(row.id).goal !== row.goal)) throw Error();
                show({ rows: value }); return;
              }
              if (!project(value) || value.sessionId !== sessionId || value.id !== args[0]) throw Error();
              const prior = known.current.get(value.id);
              if (prior && (value.workspaceId !== prior.workspaceId || value.goal !== prior.goal ||
                !prior.events.every((e, i) => matches(e, value.events[i])))) throw Error();
              if (expected.goal !== undefined && value.goal !== expected.goal) throw Error();
              if (expected.entry && !matches(expected.entry, value.events[expected.revision])) throw Error();
              known.current.set(value.id, value);
              const note = method === 'restore'
                ? expected.receipt ? '前回の受付番号を確認しました。再送はしていません。'
                  : '復元しました。次の段階はまだ進めていません。'
                : expected.entry?.kind === 'unknown' ? '結果不明の記録を保存しました。実行結果は未確認です。'
                  : '保存しました。';
              show({ run: value, note });
              setGoal('');
            } catch {
              if (epoch === generation.current && live()) {
                show({ error: true, pending: method === 'list' ? undefined : { id: args[0], expected } });
              }
            } finally {
              if (epoch === generation.current) locked.current = false;
            }
          }
          function append(part) {
            const id = crypto.randomUUID();
            void request('append', [run.id, p.revision, { ...part, id }, Date.now() + 30000],
              { receipt: id, revision: p.revision, entry: { ...part, id } });
          }
          return h('section', { 'aria-label': title, className: 'tk-phase-review',
            onKeyDown: e => e.stopPropagation(), onPaste: e => e.stopPropagation(),
            onDrop: e => { e.stopPropagation(); e.preventDefault(); } },
          h('style', null, css), h('h2', null, title),
          h('p', null, '手動記録専用。モデル・ツール・承認は動きません。公開できる内容だけを入力してください。'),
          h('small', null, 'ローカルの専用領域に保存し、会話には追加しません。未保存の入力は画面を離れると消えます。'),
          h('p', { role: 'status' }, busy ? '確認中…' : view.note),
          view.error && h('p', { role: 'alert' }, receipt
            ? '保存結果は未確認です。再送せず、受付番号と記録を照合してください。'
            : '記録を確認できません。権限・保存状態を確認し、改めて復元してください。'),
          pending && h('div', null, h('small', null, 'Run ID: ' + pending.id,
            receipt ? ' / 受付番号: ' + receipt : ''),
          button('保存状態を復元', () => request('restore', [pending.id], pending.expected), busy)),
          button('保存した検討を選ぶ', () => request('list', []), busy || !!receipt),
          view.rows && (view.rows.length ? view.rows.map(row =>
            h('article', { key: row.id }, h('strong', null, row.goal), h('small', null, 'Run ID: ' + row.id),
              button('復元する', () => request('restore', [row.id], { goal: row.goal }), busy)))
            : h('p', null, '保存した検討はありません。')),
          !run && !pending && h('article', null, h('label', null, '新しい検討の目標',
            h('textarea', { rows: 2, maxLength: 320, value: goal, disabled: busy, spellCheck: false,
              onChange: e => setGoal(e.target.value) })),
          button('検討を作成', () => {
            const id = crypto.randomUUID();
            void request('begin', [id, goal, Date.now() + 30000], { receipt: id, goal });
          }, busy || !text(goal, 320), true)),
          run && h(Transcript, { run, p }),
          p && !p.blocked && h(Editor, { key: run.id + ':' + p.revision, run, p, busy, submit: append }));
        }
        function Body({ useTabInfo, sessionId }) {
          const { tab } = useTabInfo();
          const channel = React.useSyncExternalStore(React.useCallback(notify => {
            const off = connection.subscribe(notify);
            tab.signal.addEventListener('abort', notify, { once: true });
            return () => { off(); tab.signal.removeEventListener('abort', notify); };
          }, [tab.signal]), () => tab.signal.aborted ? undefined : connection.getSnapshot()?.id);
          if (!tab.visible || tab.signal.aborted) return null;
          if (channel === undefined) return h('p', { role: 'status' },
            '接続待ちです。保存中だった場合は結果未確認です。再接続後に一覧から復元してください。');
          if (!tabLives.has(tab.signal)) tabLives.set(tab.signal, ++nextLife);
          return h(Page, { key: JSON.stringify([sessionId, tab.id, tabLives.get(tab.signal), channel]),
            sessionId, signal: tab.signal, channel });
        }
        ctx.remoteAccess.whenAccess(namespace + '/list', function* () {
          const slot = 'sidebar.right.pane.tab';
          yield ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key: pkg }, Body));
          yield ctx.sidebarRightTabs.register({ id: pkg, kind: 'tobkiri-phase-review-runs', title: () => title,
            guide: [{ id: 'open', order: 1110, title: () => title, description: () => '手動の記録を一段階ずつ復元・継続' }] });
        });
      }
      return { inject: ['remote'], async apply(ctx) {
        if (!ctx.remote.$host.isLoopback) return;
        await ctx.remote.$mount(wire);
        ctx.inject(['connection', 'remote', 'remote.' + namespace, 'remoteAccess', 'slots', 'sidebarRightTabs'], install);
      } };
    },
  });
})();
