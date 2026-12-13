// The Host also imports these validators. A stored book has no mutable
// verdict, current gate or approval flag: replay each version from gate zero.
(() => {
  const pkg = 'dsh-tobkiri-candidate-gates';
  const namespace = 'tobkiriCandidateGates';
  const markerGate = '末尾マーカー';
  const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v)
    && keys.length === Object.keys(v).length && keys.every(k => Object.hasOwn(v, k));
  const uuid = v => typeof v === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
  const hash = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
  const text = (v, n) => typeof v === 'string' && v.length <= n && !!v.trim()
    && !/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(v)
    && !/<\s*\/?\s*(?:think|thought|thinking|reasoning)\b/i.test(v);
  const label = (v, n = 60) => text(v, n) && !/[\t\n\u2028\u2029]/.test(v) && v.trim() === v;
  const identity = v => label(v, 256);
  const edition = v => Number.isInteger(v) && v >= 1 && v <= 8;
  const key = v => v.normalize('NFKC').toLowerCase();
  const stamp = (id, version) => '[[TK-END:' + id + ':v' + version + ']]';
  function plan(p) {
    if (!exact(p, ['id', 'target', 'names', 'marker', 'limit']) || !uuid(p.id) || !label(p.target, 140)
      || typeof p.marker !== 'boolean' || !edition(p.limit) || !Array.isArray(p.names)
      || !p.names.length || p.names.length + Number(p.marker) > 8) return false;
    const names = new Set([markerGate]);
    for (const name of p.names) {
      if (!label(name) || names.has(key(name))) return false;
      names.add(key(name));
    }
    return true;
  }
  const chain = p => p.marker ? [markerGate, ...p.names] : p.names;
  const body = b => exact(b, ['kind', 'answer']) && b.kind === 'candidate' && text(b.answer, 4096);

  // Only an unambiguous final line for this exact candidate/version may be
  // checked. Never render a marker as part of the public answer.
  function inspect(p, version, b) {
    if (!body(b)) return null;
    const raw = b.answer;
    const marker = stamp(p.id, version);
    const syntax = /\[\[TK-END:[a-f0-9-]{36}:v[1-9]\d{0,5}\]\]/g;
    const matches = raw.match(syntax) ?? [];
    const answer = raw.replace(syntax, '');
    if (!answer.trim() || answer.includes('[[TK-END:') || (!p.marker && matches.length)) return null;
    const status = !p.marker ? 'off' : !matches.length ? 'missing' : !matches.includes(marker) ? 'stale'
      : matches.length === 1 && raw.endsWith('\n' + marker) ? 'match' : 'interior';
    return { answer, status };
  }
  const outcomes = { pass: '合格', revise: '要修正', pause: '中断', resume: '再開',
    unknown: '結果不明', cancel: '取消' };
  const action = a => uuid(a?.receipt) && (a.result === 'change'
    ? exact(a, ['receipt', 'result', 'body']) && body(a.body)
    : exact(a, ['receipt', 'gate', 'result', 'reason']) && label(a.gate)
      && typeof a.result === 'string' && Object.hasOwn(outcomes, a.result) && text(a.reason, 768));
  const cursor = c => exact(c, ['id', 'version', 'digest', 'count']) && uuid(c.id) && edition(c.version)
    && hash(c.digest) && Number.isInteger(c.count) && c.count >= 0 && c.count <= 25;
  function choices(state, resumed, markerOK) {
    if (state === 'pass' || state === 'cancel') return [];
    if (state === 'revise' || state === 'unknown') return ['cancel'];
    if (state === 'pause') return ['resume', 'cancel'];
    return [...(markerOK ? ['pass'] : []), 'revise', ...(resumed ? [] : ['pause']), 'unknown', 'cancel'];
  }
  function replay(book) {
    if (!exact(book, ['plan', 'workspaceId', 'sessionId', 'versions']) || !plan(book.plan)
      || !identity(book.workspaceId) || !identity(book.sessionId) || !Array.isArray(book.versions)
      || !book.versions.length || book.versions.length > book.plan.limit) return null;
    const p = book.plan, gates = chain(p), seen = new Set(), history = [];
    for (const [i, v] of book.versions.entries()) {
      const version = i + 1;
      if (!exact(v, ['receipt', 'body', 'digest', 'log']) || !uuid(v.receipt) || seen.has(v.receipt)
        || !hash(v.digest) || !Array.isArray(v.log) || v.log.length > gates.length * 3 + 1
        || (i === 0 ? v.receipt !== p.id : !history.at(-1).change || v.digest === book.versions[i - 1].digest)) return null;
      const preview = inspect(p, version, v.body);
      if (!preview) return null;
      seen.add(v.receipt);
      let index = 0, state = 'pending', resumed = false;
      const allowed = () => choices(state, resumed, gates[index] !== markerGate || preview.status === 'match');
      for (const a of v.log) {
        if (!action(a) || seen.has(a.receipt) || a.gate !== gates[index] || !allowed().includes(a.result)) return null;
        seen.add(a.receipt);
        if (a.result === 'pass') {
          state = ++index === gates.length ? 'pass' : 'pending';
          resumed = false;
        } else if (a.result === 'resume') {
          state = 'pending';
          resumed = true;
        } else state = a.result;
      }
      history.push({ state, index, preview, allowed: allowed(),
        change: version < p.limit && ['pending', 'pass', 'revise'].includes(state),
        cursor: { id: p.id, version, digest: v.digest, count: v.log.length } });
    }
    return { gates, history, current: history.at(-1), seen };
  }

  // Compare validated JSON by value, independent of object key order. A
  // receipt elsewhere in the history cannot confirm a different operation.
  const same = (a, b) => a === b || !!(a && b && typeof a === 'object' && typeof b === 'object'
    && Array.isArray(a) === Array.isArray(b) && Object.keys(a).length === Object.keys(b).length
    && Object.keys(a).every(k => Object.hasOwn(b, k) && same(a[k], b[k])));
  function receiptVersion(saved, intent) {
    const { before, action, receipt } = intent;
    if (!before) return saved.versions[0].receipt === receipt && same(saved.plan, intent.plan)
      && same(saved.versions[0].body, intent.body) ? 1 : null;
    const n = before.versions.length, count = before.versions[n - 1].log.length;
    const current = saved.versions[n - 1];
    if (!current) return null;
    // A later read may include subsequent writes. Require the entire prior
    // snapshot, then the exact new entry at the agreed slot, not the tail.
    const versions = saved.versions.slice(0, n);
    versions[n - 1] = { ...current, log: current.log.slice(0, count) };
    if (!same(before, { ...saved, versions })) return null;
    if (action.result !== 'change') return same(current.log[count], { ...action, receipt }) ? n : null;
    const next = saved.versions[n];
    return current.log.length === count && next?.receipt === receipt && same(next.body, action.body) ? n + 1 : null;
  }

  const validators = { sessionId: identity, id: uuid, plan, body, action, cursor, expires: Number.isSafeInteger };
  function codec(name, test) {
    return { mode: 'strict', typeSymbol: pkg + '#' + name, create: () => ({ parse(value) {
      if (!test(value)) throw Error('Invalid candidate gate ' + name);
      return value;
    } }) };
  }
  const catalog = codec('catalog', rows => Array.isArray(rows) && rows.length <= 24 && rows.every(r =>
    exact(r, ['id', 'target', 'version']) && uuid(r.id) && label(r.target, 140) && edition(r.version)));
  const record = codec('record', replay);
  const endpoint = (method, names, result = record) => ({
    id: pkg + '#' + namespace + '/' + method, namespace, method, service: namespace,
    invocation: { kind: 'direct' }, result,
    parameters: names.map(name => ({ source: 'json', name, wire: name, codec: codec(name, validators[name]) })),
  });
  const wire = { package: pkg, descriptors: [
    endpoint('list', ['sessionId'], catalog), endpoint('read', ['sessionId', 'id']),
    endpoint('create', ['sessionId', 'plan', 'body', 'expires']),
    endpoint('record', ['sessionId', 'cursor', 'action', 'expires']),
  ] };
  if (typeof window === 'undefined') { module.exports = { wire, validators, replay, inspect, stamp, receiptVersion }; return; }

  window.__ModuleLoader__.load({
    id: pkg,
    factory(require) {
      const React = require('react');
      const h = React.createElement;
      const title = '候補の版別判定';
      const css = [
        '.tk-cg{height:100%;overflow:auto;box-sizing:border-box;padding:16px;font:14px/1.6 system-ui;overflow-wrap:anywhere}',
        '.tk-cg :is(h2,h3,strong){font-weight:650;margin:8px 0}.tk-cg h2{font-size:17px}',
        '.tk-cg :is(p,li){margin:6px 0}.tk-cg small{display:block;font-size:12px}',
        '.tk-cg :is(input,textarea,select,button){font:inherit;color:inherit;background:transparent;border:1px solid GrayText;border-radius:8px;padding:6px 10px;margin:5px 0;max-width:100%;box-sizing:border-box}',
        '.tk-cg :is(input,textarea,select){display:block;width:100%}.tk-cg textarea{resize:vertical}',
        '.tk-cg button{display:block;cursor:pointer}.tk-cg .primary{color:white;background:#185853}',
        '.tk-cg button:disabled{opacity:.5;cursor:default}.tk-cg :focus-visible{outline:2px solid Highlight}',
        '.tk-cg article,.tk-cg details{border-top:1px solid GrayText;margin:10px 0;padding-top:8px}',
        '.tk-cg summary{cursor:pointer}.tk-cg label{display:block;margin-block:8px}',
        '.tk-cg pre{white-space:pre-wrap;font:inherit;background:color-mix(in srgb,currentColor 7%,transparent);padding:8px}',
      ].join('\n');
      const button = (label, onClick, disabled, primary = false) =>
        h('button', { type: 'button', onClick, disabled, className: primary ? 'primary' : undefined }, label);
      const options = pairs => pairs.map(([k, name]) => h('option', { value: k, key: k }, name));
      const stampLabels = { match: '今回の末尾に一致（内容は未検証）', missing: 'マーカーなし',
        interior: '途中・重複・末尾不一致', stale: '別の候補または版のマーカー' };
      function Editor({ book, busy, save, back }) {
        const [draft, set] = React.useState(() => ({ id: crypto.randomUUID(), target: '', names: '',
          limit: '4', marker: 'off', kind: '', answer: '' }));
        const update = key => e => set({ ...draft, [key]: e.target.value });
        // Do not use maxlength: a paste could truncate trailing text and
        // silently turn an interior marker into a final suffix.
        const input = (key, label, rows) => h('label', null, label, h(rows ? 'textarea' : 'input',
          { rows, value: draft[key], onChange: update(key), disabled: busy, spellCheck: false, autoComplete: 'off' }));
        const select = (key, label, list) => h('label', null, label, h('select',
          { value: draft[key], onChange: update(key), disabled: busy }, options(list)));
        const p = book ? book.plan : { id: draft.id, target: draft.target.trim(), marker: draft.marker === 'on',
          limit: Number(draft.limit), names: draft.names.split('\n').map(s => s.trim()).filter(Boolean) };
        const v = (book?.versions.length ?? 0) + 1;
        const b = { kind: draft.kind, answer: draft.answer };
        const preview = inspect(p, v, b);
        const unchanged = book && book.versions.at(-1).body.answer === b.answer;
        return h('article', null,
          h('h3', null, book ? p.target + ' / 新しい版 ' + v : '新しい判定手順'),
          h('small', null, '候補ID: ' + p.id),
          book ? h('p', null, '手順は同じですが、前の版の判定は無効です。全項目が未判定から始まります。')
            : h(React.Fragment, null, input('target', '対象名'),
              input('names', '判定名（1行1件・上から順に固定）', 3),
              select('marker', '末尾判定', [['off', '使わない'], ['on', '先頭の判定に追加']]),
              select('limit', '版数の上限', Array.from({ length: 8 }, (_, i) => [String(i + 1), i + 1 + ' 版'])),
              h('small', null, '対象名は140文字、判定名は各60文字以内。マーカーを含めて最大8件。同名と「末尾マーカー」は不可。')),
          select('kind', '対象の状態', [['', '選んでください'], ['candidate', '公開できる完成候補'],
            ['waiting', 'ツール結果待ち'], ['unknown', '不明']]),
          b.kind && b.kind !== 'candidate' && h('p', null, '完成候補以外は登録できません。'),
          p.marker && h('div', null, h('small', null, 'この候補専用。最後の独立した行と照合し、認証や承認には使いません。'),
            h('pre', null, stamp(p.id, v))),
          input('answer', '候補の公開本文', 5),
          h('small', null, b.answer.length + ' / 4096'),
          b.answer && !preview && b.kind === 'candidate' && h('p', null, '4,096文字超、空白のみ、制御文字、思考タグ、形式外のマーカーは保存できません。'),
          unchanged && h('p', null, '前の版と同じ内容です。'),
          p.marker && preview && h('p', null, stampLabels[preview.status]),
          button(book ? '版を追加して判定をリセット' : '手順と初版を保存', () => save(p, b),
            busy || !plan(p) || !preview || unchanged, true),
          button('編集をやめる', back, busy));
      }
      const states = { pending: '未判定', pass: '全項目に手動合格', revise: '要修正。新しい版が必要です。',
        pause: '中断。再開後も同じ項目です。', unknown: '結果不明。再判定できません。', cancel: '取消済み' };
      function Edition({ book, history, gates, index }) {
        const v = book.versions[index], p = history[index];
        return h('article', null,
          h('strong', null, '版 ' + (index + 1) + ' / ' + book.plan.limit + ' · ' + states[p.state]),
          h('pre', null, p.preview.answer),
          h('small', null, '入力 SHA-256: ' + v.digest),
          h('small', null, '版の受付番号: ' + v.receipt),
          p.preview.status !== 'off' && h('p', null, stampLabels[p.preview.status]),
          ...gates.map((gate, i) => {
            const entries = v.log.filter(a => a.gate === gate);
            return h('div', { key: gate },
              h('p', null, (i + 1) + '. ' + gate + ' · ' + (i < p.index ? '手動合格' : '未合格')),
              ...entries.map(a => h('details', { key: a.receipt },
                h('summary', null, outcomes[a.result] + 'の根拠'), h('pre', null, a.reason),
                h('small', null, '受付番号: ' + a.receipt))));
          }));
      }
      function Decision({ current, gates, submit, busy }) {
        const [result, choose] = React.useState('');
        const [reason, set] = React.useState('');
        const gate = gates[current.index];
        return h('article', null,
          h('h3', null, '判定対象：' + gate),
          gate === markerGate && current.preview.status !== 'match' &&
            h('p', null, '末尾が一致しないため合格を記録できません。'),
          h('label', null, '今回の結果', h('select', { value: result, disabled: busy,
            onChange: e => choose(e.target.value) },
          options([['', '結果を選んでください'], ...current.allowed.map(k => [k, outcomes[k]])]))),
          result === 'cancel' && h('p', null, 'この候補を終了し、次の版も追加できなくなります。元には戻せません。'),
          result === 'unknown' && h('p', null, 'この候補での以後の判定はできません。'),
          h('label', null, '根拠・理由', h('textarea', { value: reason, rows: 3, spellCheck: false,
            disabled: busy, onChange: e => set(e.target.value) })),
          h('small', null, reason.length + ' / 768'),
          button(result ? outcomes[result] + 'を確定' : '結果を確定', () => submit({ gate, result, reason }),
            busy || !current.allowed.includes(result) || !text(reason, 768), true));
      }
      function install(ctx) {
        const rpc = ctx.remote[namespace], resets = new Set();
        ctx.on('connection/reset', () => { for (const reset of resets) reset(); });
        function Page({ sessionId, signal }) {
          const [view, show] = React.useState({});
          const generation = React.useRef(0), locked = React.useRef(false);
          const { book, busy, editing, pending } = view;
          const data = book && replay(book);
          React.useEffect(() => {
            function reset() { generation.current++; locked.current = false; }
            function clear() { reset(); show({}); }
            resets.add(clear);
            return () => { resets.delete(clear); reset(); };
          }, []);

          async function request(method, args, id, intent) {
            if (locked.current || signal.aborted) return;
            if (method === 'record' && data.seen.has(intent.receipt)) {
              show({ error: '使用済みの受付番号です。送信していません。一覧から読み直してください。' });
              return;
            }
            const epoch = ++generation.current;
            locked.current = true;
            show({ ...view, busy: true, error: false });
            try {
              const reply = await rpc[method](sessionId, ...args);
              if (epoch !== generation.current || signal.aborted) return;
              if (!reply.ok) throw Error();
              const value = reply.value;
              if (method === 'list') { show({ rows: value }); return; }
              const state = replay(value);
              if (!state || value.sessionId !== sessionId || value.plan.id !== id) throw Error();
              const confirmed = intent && receiptVersion(value, intent);
              if (intent && !confirmed) {
                show({ pending: { id, intent },
                  error: '今回の保存を確認できません。受付番号だけではなく、版と記録の内容も一致する必要があります。' });
                return;
              }
              show({ book: value, note: method !== 'read' ? '保存しました。'
                : !intent ? '読み取りのみ。判定は進めていません。'
                  : '版 ' + confirmed + ' の内容と受付番号を照合しました。再送はしていません。' });
            } catch {
              if (epoch === generation.current && !signal.aborted) show({ pending: id && { id, intent },
                error: '保存状態・権限・版を確認できません。再送せず読み直してください。' });
            } finally {
              if (epoch === generation.current) locked.current = false;
            }
          }
          function submit(action) {
            const receipt = crypto.randomUUID();
            void request('record', [data.current.cursor, { ...action, receipt }, Date.now() + 30000], book.plan.id,
              { before: book, action, receipt });
          }
          function save(p, b) {
            if (book) submit({ result: 'change', body: b });
            else void request('create', [p, b, Date.now() + 30000], p.id, { plan: p, body: b, receipt: p.id });
          }
          const read = (id, intent) => request('read', [id], id, intent);
          return h('section', { 'aria-label': title, className: 'tk-cg',
            onKeyDown: e => e.stopPropagation(), onPaste: e => e.stopPropagation(),
            onDrop: e => { e.stopPropagation(); e.preventDefault(); } },
          h('style', null, css), h('h2', null, title),
          h('p', null, '手動記録専用。会話・モデル・ツール・操作承認には影響しません。'),
          h('small', null, '入力は専用領域に平文で保存します。秘密や内部の思考は貼らないでください。未保存の入力は画面を離れると消えます。'),
          h('p', { role: 'status' }, busy ? '確認中…' : view.note),
          view.error && h('p', { role: 'alert' }, view.error),
          pending && h('div', null, h('small', null, '候補ID: ' + pending.id,
            pending.intent ? ' / 受付番号: ' + pending.intent.receipt : ''),
          button('保存状態を照合', () => read(pending.id, pending.intent), busy)),
          editing ? h(Editor, { book, busy, save, back: () => show({ book }) })
            : h(React.Fragment, null,
              button('保存した候補を選ぶ', () => request('list', []), busy),
              !book && !pending && button('新しい候補', () => show({ editing: true }), busy),
              view.rows && (view.rows.length ? view.rows.map(row =>
                h('article', { key: row.id }, h('strong', null, row.target), h('small', null, row.id + ' · 版 ' + row.version),
                  button('判定を読み込む', () => read(row.id), busy))) : h('p', null, '保存した候補はありません。')),
              book && h(React.Fragment, null,
                h('h3', null, book.plan.target), h('small', null, '候補ID: ' + book.plan.id),
                h(Edition, { ...data, book, index: book.versions.length - 1 }),
                !!data.current.allowed.length && h(Decision, { ...data, key: JSON.stringify(data.current.cursor), submit, busy }),
                data.current.change && button('変更後の版を追加…', () => show({ book, editing: true }), busy),
                book.versions.length === book.plan.limit && h('p', null, '版数の上限に達しました。'),
                ...data.history.slice(0, -1).map((p, i) => h('details', { key: p.cursor.version },
                  h('summary', null, '過去の版 ' + (i + 1) + '（現版に無効）'), h(Edition, { ...data, book, index: i }))))));
        }
        function Body({ useTabInfo, sessionId }) {
          const { tab } = useTabInfo();
          return !tab.visible || tab.signal.aborted ? null
            : h(Page, { key: JSON.stringify([sessionId, tab.id]), sessionId, signal: tab.signal });
        }
        ctx.remoteAccess.whenAccess(namespace + '/list', function* () {
          const slot = 'sidebar.right.pane.tab';
          yield ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key: pkg }, Body));
          yield ctx.sidebarRightTabs.register({ id: pkg, kind: 'tobkiri-candidate-gates', title: () => title,
            guide: [{ id: 'open', order: 590, title: () => title, description: () => '公開候補の版ごとに判定順と根拠を残す' }] });
        });
      }
      return { inject: ['remote'], async apply(ctx) {
        if (!ctx.remote.$host.isLoopback) return;
        await ctx.remote.$mount(wire);
        ctx.inject(['remote', 'remote.' + namespace, 'remoteAccess', 'slots', 'sidebarRightTabs'], install);
      } };
    },
  });
})();
