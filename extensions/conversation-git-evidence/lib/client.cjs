// Public boundary shared by the browser, host and persisted record decoder.
// No API accepts a command, commit message, branch, URL, author or file body.
(() => {
  const pkg = 'dsh-conversation-git-evidence', namespace = 'conversationGitEvidence';
  const LIMIT = 64;
  const exact = (o, names) => o && typeof o === 'object' && !Array.isArray(o) &&
    Object.keys(o).length === names.length && names.every(n => Object.hasOwn(o, n));
  const id = value => typeof value === 'string' && /^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]{0,127}$/.test(value);
  const hash = s => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s) && !/^0+$/.test(s);
  const digest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
  const index = n => Number.isSafeInteger(n) && n >= 0;
  const anchor = a => exact(a, ['turn', 'start', 'end', 'began', 'ended']) &&
    index(a.turn) && a.turn > 0 && index(a.start) && index(a.end) && a.end > a.start &&
    index(a.began) && index(a.ended) && a.ended >= a.began;
  const names = text => typeof text === 'string' && text.length <= 140 &&
    /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_-][a-z0-9_.-]{0,99}$/.test(text) &&
    !/-\/|--.*\/|\.\.|\.git$|[.]$|(?:github_pat_|gh[pousr]_|sk-|akia|token[_.-]|password[_.-]|secret[_.-])/i.test(text);
  const row = r => exact(r, ['at', 'repo', 'sha', 'op', 'state', 'patch']) && anchor(r.at) &&
    names(r.repo) && ['commit', 'push'].includes(r.op) && typeof r.patch === 'boolean' &&
    (r.sha === null ? !r.patch : hash(r.sha)) &&
    (r.state === 'reference' ? r.op === 'commit' && hash(r.sha)
      : ['unknown', 'failed'].includes(r.state) && (r.op === 'push' || r.sha === null));
  const key = r => [r.at.start, r.op, r.repo, r.sha ?? ''].join(':');
  const validRows = rows => Array.isArray(rows) && rows.length <= LIMIT && Array.from(rows).every(row) &&
    new Set(rows.map(key)).size === rows.length;

  // Key order may differ across the storage and wire codecs. Row order,
  // both turn boundaries, the entire SHA and the manual state may not.
  const point = at => at && [at.turn, at.start, at.end, at.began, at.ended];
  const fields = r => [point(r.at), r.repo, r.sha, r.op, r.state, r.patch];
  const sameRows = (a, b) => JSON.stringify(a.map(fields)) === JSON.stringify(b.map(fields));
  function change(rows, action, item) {
    const i = rows.findIndex(r => key(r) === key(item));
    if (action === 'add') return i < 0 ? [...rows, item] : null;
    if (action === 'remove' && i >= 0 && sameRows([rows[i]], [item])) return rows.filter((_, j) => i !== j);
    return null;
  }

  // A canonical GitHub commit URL is a user-provided label, not a receipt.
  // Deliberately don't let URL parsers coerce other authorities or dot segments.
  function parse(input, op, state, at, patchSha = null) {
    if (typeof input !== 'string' || input.length > 220 || /[^\x21-\x7e]/.test(input)) return null;
    const capture = /^https:\/\/github\.com\/([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)\/commit\/([a-fA-F0-9]{40})$/.exec(input);
    const repo = (capture?.[1] ?? input).toLowerCase();
    const sha = capture?.[2].toLowerCase() ?? null;
    if (patchSha !== null && (!hash(patchSha) || sha !== patchSha)) return null;
    const item = { at, repo, sha, op, state, patch: patchSha !== null };
    return row(item) ? item : null;
  }

  // Compare ONLY the initial format-patch envelope. No body/subject is
  // decoded or retained; this does not authenticate a repository or a push.
  async function patchHead(file) {
    if (!file || file.size < 71 || file.size > 16 * 1024 * 1024) return null;
    const bytes = new Uint8Array(await file.slice(0, 71).arrayBuffer());
    const hit = /^From ([a-f0-9]{40}) Mon Sep 17 00:00:00 2001([\r\n])$/.exec(String.fromCharCode(...bytes));
    if (!hit || !hash(hit[1])) return null;
    if (hit[2] === '\r' && new Uint8Array(await file.slice(71, 72).arrayBuffer())[0] !== 10) return null;
    return hit[1];
  }

  const scope = s => exact(s, ['sessionId', 'workspaceId']) && id(s.sessionId) && id(s.workspaceId);
  const read = s => exact(s, ['at']) && (s.at === null || anchor(s.at));
  const mutation = m => exact(m, ['action', 'item', 'revision', 'confirmed', 'reviewedAt']) &&
    row(m.item) && digest(m.revision) && m.confirmed === true &&
    (m.reviewedAt === null || anchor(m.reviewedAt)) &&
    (m.action === 'remove' || (m.action === 'add' && m.reviewedAt !== null &&
      JSON.stringify(point(m.reviewedAt)) === JSON.stringify(point(m.item.at))));
  const view = v => exact(v, ['revision', 'rows']) && digest(v.revision) && validRows(v.rows);
  const result = x => x?.status === 'saved'
    ? exact(x, ['status', 'view', 'previousRevision']) && digest(x.previousRevision) &&
      view(x.view) && x.view.revision !== x.previousRevision
    : exact(x, ['status', 'view']) && (['current', 'limit'].includes(x.status) ? view(x.view)
      : ['blocked', 'unconfirmed', 'conflict'].includes(x.status) && x.view === null);
  function acknowledge(before, action, item, response) {
    const unknown = { status: 'unconfirmed', view: null };
    if (!result(response) || response.status === 'current') return unknown;
    if (response.status === 'limit' && (response.view.revision !== before.revision ||
        !sameRows(response.view.rows, before.rows))) return unknown;
    if (response.status !== 'saved') return response;
    const expected = change(before.rows, action, item);
    return expected && response.previousRevision === before.revision && sameRows(response.view.rows, expected)
      ? response : unknown;
  }
  function codec(name, check) {
    return { mode: 'strict', typeSymbol: pkg + '#' + name,
      create: () => ({ parse(value) { if (!check(value)) throw Error('Invalid reference'); return value; } }) };
  }
  function method(name, check) {
    const param = (wire, f) => ({ wire, name: wire, source: 'json', codec: codec(wire + name, f) });
    return { id: pkg + '#' + namespace + '/' + name, method: name, namespace, service: namespace, invocation: { kind: 'direct' },
      parameters: [param('scope', scope), param('request', check)], result: codec('response', result) };
  }
  const wire = { package: pkg, descriptors: [method('inspect', read), method('link', mutation)] };
  if (typeof window === 'undefined') {
    module.exports = { wire, scope, read, mutation, parse, patchHead, row, anchor, validRows, key, LIMIT,
      point, fields, sameRows, change, acknowledge };
    return;
  }

  window.__ModuleLoader__.load({
    id: pkg,
    factory(require) {
      const React = require('react');
      const h = React.createElement;
      const label = 'Git の手動リンク';
      const text = item => item.op + ' · ' + (item.state === 'failed' ? '失敗（本人申告）'
        : item.state === 'reference' ? '固定参照（本人指定・実行未確認）'
          : item.op === 'push' ? '不明（受領証なし）' : '結果不明');
      const css = '.cge{margin:auto;width:min(620px,92vw);max-height:88dvh;overflow:auto;padding:20px;'
        + 'font:14px/1.55 system-ui;color:var(--dsw-alias-label-primary,CanvasText);background:var(--dsw-alias-bg-layer-2,Canvas);'
        + 'border:1px solid #8886;border-radius:18px;overflow-wrap:anywhere;white-space:normal;text-align:left;box-shadow:0 16px 44px #0003}'
        + '.cge::backdrop{background:#12182666}.cge h2{font-size:19px}.cge h3{font-size:15px;margin-top:12px}'
        + '.cge p,.cge label{display:block;margin:8px 0}.cge li{border-top:1px solid #8885;padding:10px 0}'
        + '.cge code{display:block;white-space:normal;word-break:break-all}.cge aside{padding:10px;background:#568bca17;border-radius:10px}'
        + '.cge :is(button,input,select){color:inherit;font:inherit;padding:6px 9px;border-radius:8px;border:1px solid #8887}'
        + '.cge input[type=text]{display:block;width:100%;box-sizing:border-box}.cge input[type=checkbox]{appearance:auto;margin-right:6px}'
        + '.cge select{margin-left:8px;color:CanvasText;background:Canvas}.cge button{cursor:pointer;margin:4px 6px 2px 0}'
        + '.cge button:disabled{opacity:.48;cursor:default}.cge [data-save]:enabled{background:#155eae;color:white}'
        + '.cge footer{display:flex;justify-content:flex-end;position:sticky;bottom:0}.cge footer button{background:var(--dsw-alias-bg-layer-2,Canvas)}';

      function install(ctx) {
        const list = ctx.workspaces.list;
        const api = ctx.remote.conversationGitEvidence;
        const buttons = new Map(), dismiss = new Set();
        ctx.on('connection/reset', () => { for (const f of dismiss) f(); });
        const refKey = (sessionId, at) => JSON.stringify([sessionId, at.turn, at.start, at.end, at.began, at.ended]);

        function Add({ at, send, busy }) {
          const [mode, pick] = React.useState('commit/reference');
          const [target, input] = React.useState('');
          const [patch, setPatch] = React.useState(null);
          const [ok, consent] = React.useState(false);
          const revision = React.useRef(0);
          const [op, state] = mode.split('/');
          const item = parse(target, op, state, at, patch);
          const hashRequired = state === 'reference';
          const example = hashRequired ? 'https://github.com/owner/repo/commit/40桁のSHA'
            : op === 'commit' ? 'owner/repo' : 'owner/repo または固定コミット URL';
          function clear() {
            consent(false); revision.current++; setPatch(null);
          }
          async function compare(e) {
            const file = e.target.files[0], candidate = ++revision.current;
            e.target.value = '';
            consent(false); setPatch('reading');
            let checked = null;
            try { checked = await patchHead(file); } catch { /* don't show filenames */ }
            if (candidate === revision.current) setPatch(checked ?? 'invalid');
          }
          return h('section', null,
            h('h3', null, 'ターン ' + at.turn + ' に関連付ける'),
            h('label', null, '手動で残す情報', h('select', { value: mode, disabled: busy,
              onChange: e => { clear(); pick(e.target.value); input(''); } },
              h('option', { value: 'commit/reference' }, 'commit の固定参照'),
              h('option', { value: 'push/unknown' }, 'push · 不明（受領証なし）'),
              h('option', { value: 'push/failed' }, 'push · 失敗（本人申告）'),
              h('option', { value: 'commit/unknown' }, 'commit · 結果不明'),
              h('option', { value: 'commit/failed' }, 'commit · 失敗（本人申告）'))),
            h('label', null, 'GitHub の対象', h('input', { type: 'text', maxLength: 220,
              placeholder: example, disabled: busy, value: target, spellCheck: false, autoComplete: 'off',
              onChange: e => { clear(); input(e.target.value); } })),
            target && !parse(target, op, state, at) && h('p', { role: 'alert' }, '形式を確認してください：' + example),
            parse(target, op, state, at)?.sha && h('label', null, '任意：手元の .patch の先頭 SHA と照合 ',
              h('input', { type: 'file', accept: '.patch', disabled: busy, onChange: compare })),
            patch && h('p', { role: item ? 'status' : 'alert' },
              patch === 'reading' ? '照合中…' : item ? '先頭の SHA が一致。出所や実行の証明ではありません。'
                : '先頭の SHA が一致しないか、対応するパッチではありません。',
              h('button', { type: 'button', disabled: busy, onClick: clear }, '照合を解除')),
            item && h('aside', null,
              h('strong', null, item.repo + ' · ' + text(item)), h('code', null, item.sha ?? 'SHA なし'),
              h('label', null, h('input', { type: 'checkbox', checked: ok, disabled: busy,
                onChange: e => consent(e.target.checked) }), 'このターンと対象を自分で確認しました。'),
              h('button', { type: 'button', 'data-save': '', disabled: !ok || busy,
                onClick: () => { consent(false); send('add', item); } }, '手動リンクを保存')));
        }

        function Dialog({ sessionId, workspace, at, close }) {
          const ref = React.useRef(null);
          const live = React.useRef(false), lock = React.useRef(false);
          const [invalid, invalidate] = React.useState(false);
          const [state, set] = React.useState({});
          const [removing, remove] = React.useState(null);
          const scope = { workspaceId: workspace.workspaceId, sessionId };
          const snapshot = React.useSyncExternalStore(React.useCallback(fn => list.subscribe(fn), []), () => list.getSnapshot());
          const choices = snapshot.items.filter(w => w.sessionIds.includes(sessionId));
          const active = !invalid && choices.length === 1 && choices[0].workspaceId === scope.workspaceId &&
            choices[0].path === workspace.path && choices[0].createdAt === workspace.createdAt;
          React.useLayoutEffect(() => { if (!active) invalidate(true); }, [active]);
          React.useLayoutEffect(() => {
            const dialog = ref.current;
            let valid = true;
            live.current = true;
            dialog.showModal();
            if (!active) return () => { live.current = false; dialog.close(); };
            const fail = () => { if (valid) set({ status: 'blocked' }); };
            void api.inspect(scope, { at }).then(reply => {
              if (valid && reply.ok && result(reply.value) && reply.value.status === 'current') set(reply.value);
              else fail();
            }, fail);
            return () => { live.current = valid = false; dialog.close(); };
          }, []);
          async function send(action, item) {
            if (lock.current || !active || !state.view) return;
            lock.current = true;
            set({ view: state.view, busy: true });
            remove(null);
            let response = { status: 'unconfirmed' };
            try {
              const reply = await api.link(scope, { action, item, reviewedAt: at, revision: state.view.revision, confirmed: true });
              if (reply.ok) response = acknowledge(state.view, action, item, reply.value);
            } catch { /* don't replay a mutation on a lost response */ }
            if (live.current) set(response);
            lock.current = false;
          }
          function visit(entry) {
            const button = buttons.get(refKey(sessionId, entry.at));
            if (!button?.isConnected) return;
            close();
            requestAnimationFrame(() => {
              if (!button.isConnected) return;
              button.focus({ preventScroll: true });
              button.scrollIntoView({ block: 'center' });
            });
          }
          const { busy, view } = state;
          const status = !active ? 'blocked' : state.status;
          const notice = {
            saved: '手動リンクを更新しました。Git 操作はしていません。',
            blocked: '会話・作業場所・ターンの対応や権限を確認できません。変更中だった場合は結果不明です。閉じて再確認してください。',
            unconfirmed: 'リンクの変更結果は不明です。再度開いて確認してください。',
            conflict: '同じリンクがあるか、会話・作業場所・一覧が変わりました。閉じてからもう一度確認してください。',
            limit: '1 会話につき 64 件までです。不要なリンクを解除してください。',
          }[status];
          return h('dialog', { ref, className: 'cge', 'aria-label': label,
            onCancel: e => { e.preventDefault(); if (!busy) close(); } },
          h('style', null, css), h('h2', null, label),
          h('p', null, '作業場所：', h('strong', null, workspace.title), ' · 会話 ID：', sessionId),
          h('p', null, '本人が指定した対応です。Git の実行・通信はしません。commit の帰属と push 成功は確認できません。'),
          !status && h('p', { role: 'status' }, '確認中…'),
          notice && h('p', { role: status === 'saved' ? 'status' : 'alert' }, notice),
          active && view && h(React.Fragment, null,
            at && h(Add, { at, send, busy, key: view.revision }),
            h('h3', null, 'この会話のリンク · ' + view.rows.length + ' 件'),
            !view.rows.length && h('p', null, '各ターン末尾の「Git を関連付ける」から追加できます。'),
            h('ul', null, view.rows.map(item => {
              const which = key(item), mounted = buttons.get(refKey(sessionId, item.at))?.isConnected;
              return h('li', { key: which }, h('strong', null, item.repo), ' · ' + text(item),
                h('code', null, item.sha ?? 'SHA なし'),
                item.patch && h('div', null, '登録時にパッチ先頭の SHA と照合（本人側）'),
                h('button', { type: 'button', disabled: !!busy || !mounted, onClick: () => visit(item) },
                  'ターン ' + item.at.turn + ' へ'),
                !mounted && h('span', null, '先に該当ターンを表示してください。'),
                removing === which ? h(React.Fragment, null,
                  h('button', { type: 'button', disabled: busy, onClick: () => send('remove', item) }, 'このリンクだけ解除'),
                  h('button', { type: 'button', disabled: busy, onClick: () => remove(null) }, '戻る'))
                  : h('button', { type: 'button', disabled: busy, onClick: () => remove(which) }, '解除'));
            }))),
          h('footer', null, h('button', { type: 'button', disabled: busy, onClick: close }, '閉じる')));
        }

        function Entry({ sessionId, turn }) {
          const [opened, show] = React.useState(null);
          const [missing, warn] = React.useState(false);
          const button = React.useRef(null);
          const at = !turn ? null : { turn: turn.turn, start: turn.start?.seq, end: turn.end?.seq,
            began: turn.start?.time, ended: turn.end?.time };
          const valid = at && turn.status === 'closed' && anchor(at);
          const address = valid && refKey(sessionId, at);
          React.useLayoutEffect(() => {
            if (!address) return;
            const owner = button.current;
            buttons.set(address, owner);
            return () => { if (buttons.get(address) === owner) buttons.delete(address); };
          }, [address]);
          const context = address || sessionId;
          React.useLayoutEffect(() => {
            if (!opened) return;
            if (opened.context !== context) { show(null); return; }
            const reset = () => show(null);
            dismiss.add(reset);
            return () => dismiss.delete(reset);
          }, [context, opened]);
          if (turn && !valid) return null;
          function open() {
            const options = list.getSnapshot().items.filter(w => w.sessionIds.includes(sessionId));
            warn(options.length !== 1);
            if (options.length === 1) {
              const { workspaceId, path, title, createdAt } = options[0];
              show({ context, workspace: { workspaceId, path, title, createdAt } });
            }
          }
          return h(React.Fragment, null,
            h('button', { type: 'button', ref: button, onClick: open, style: { cursor: 'pointer',
              padding: '4px 7px', fontSize: '12px', borderRadius: '6px', border: '1px solid #8885' },
              'aria-label': at ? 'ターン ' + at.turn + ' に Git を関連付ける' : 'この会話の Git リンク' },
            at ? 'Git を関連付ける' : 'この会話の Git リンク'),
            missing && h('span', { role: 'alert' }, '作業場所を特定できません。'),
            opened?.context === context && h(Dialog, { sessionId, workspace: opened.workspace, at, close: () => show(null) }));
        }

        ctx.remoteAccess.whenAccess(namespace + '/inspect', function* () {
          yield ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
            name: 'conversation.chat.turnTail', id: 'tobkiri-git-reference', order: 910,
          }, Entry));
          yield ctx.slots.inject('conversation.session.panel.section', () => ctx.slots.register({
            name: 'conversation.session.panel.section', id: 'tobkiri-git-links', order: 115, label: () => label,
          }, Entry));
        });
      }
      return { inject: ['remote'], async apply(ctx) {
        if (!ctx.remote.$host.isLoopback) return;
        await ctx.remote.$mount(wire);
        ctx.inject(['remote', 'remote.conversationGitEvidence', 'remoteAccess', 'workspaces', 'slots'], install);
      } };
    },
  });
})();
