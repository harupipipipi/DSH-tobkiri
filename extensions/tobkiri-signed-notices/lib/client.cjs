// One format, also used in the browser before a file may leave the picker.
(() => {
  const pkg = 'dsh-tobkiri-signed-notices', namespace = 'tobkiriSignedNotices';
  const purpose = 'tobkiri/peer-notice/v1';
  const kinds = { review: 'レビューの依頼', followup: '折り返しの依頼' };
  const uuid = x => typeof x === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
  const digest = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
  const key = x => typeof x === 'string' && /^[A-Za-z0-9_-]{43}$/.test(x);
  const positive = n => Number.isSafeInteger(n) && n > 0;
  const time = x => positive(x) && x < 8640000000000000;
  const kind = x => typeof x === 'string' && Object.hasOwn(kinds, x);
  const exact = (value, names) => value && typeof value === 'object' && !Array.isArray(value) &&
    names.length === Object.keys(value).length && names.every(k => Object.hasOwn(value, k));
  const scope = x => exact(x, ['workspaceId', 'sessionId']) && uuid(x.workspaceId) &&
    typeof x.sessionId === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,127}$/.test(x.sessionId);

  function unpack(raw) {
    if (typeof raw !== 'string' || raw.length > 1024 || /[^\x21-\x7e]/.test(raw)) return null;
    try {
      const pair = JSON.parse(raw);
      if (!Array.isArray(pair) || pair.length !== 2 || JSON.stringify(pair) !== raw) return null;
      const [body, signature] = pair;
      if (!Array.isArray(body) || body.length !== 10 || typeof signature !== 'string' ||
        !/^[a-zA-Z0-9_-]{86}$/.test(signature)) return null;
      const [tag, from, to, workspace, generation, issued, expires, event, nonce, code] = body;
      if (tag !== purpose || !uuid(from) || !uuid(to) || from === to || !uuid(workspace) ||
        !positive(generation) || !time(issued) || !time(expires) || expires <= issued || expires - issued > 300000 ||
        !uuid(event) || typeof nonce !== 'string' || !/^[0-9a-f]{32}$/.test(nonce) || /^0+$/.test(nonce) ||
        !kind(code)) return null;
      return { body, signature, from, to, workspace, generation, issued, expires, event, nonce, code };
    } catch { return null; }
  }

  function request(x) {
    if (!x || typeof x !== 'object') return false;
    if (x.op === 'inspect') return exact(x, ['op']);
    if (x.op === 'initialize') return exact(x, ['op', 'confirmed']) && x.confirmed === true;
    if (!digest(x.version)) return false;
    if (x.op === 'preview') return exact(x, ['op', 'version', 'raw']) && !!unpack(x.raw);
    if (x.confirmed !== true) return false;
    const fields = ['op', 'version', 'confirmed'];
    if (x.op === 'enroll') return exact(x, [...fields, 'sender', 'key', 'pin']) &&
      uuid(x.sender) && key(x.key) && digest(x.pin);
    if (x.op === 'revoke') return exact(x, fields);
    return x.op === 'accept' && exact(x, [...fields, 'raw']) && !!unpack(x.raw);
  }

  const item = x => exact(x, ['code', 'at', 'generation', 'digest']) &&
    kind(x.code) && time(x.at) && positive(x.generation) && digest(x.digest);
  const view = x => exact(x, ['version', 'receiver', 'sender', 'generation', 'pin', 'total', 'latest']) &&
    digest(x.version) && uuid(x.receiver) && (x.sender === null || uuid(x.sender)) &&
    positive(x.generation) && (x.pin === null || digest(x.pin)) &&
    Number.isSafeInteger(x.total) && x.total >= 0 && x.total <= 512 &&
    Array.isArray(x.latest) && x.latest.length <= 5 && x.latest.every(item);
  function result(x) {
    if (!exact(x, ['status', 'view', 'preview'])) return false;
    if (x.status === 'verified') return view(x.view) && item(x.preview);
    if (x.preview !== null) return false;
    if (['off', 'unavailable', 'unknown'].includes(x.status)) return x.view === null;
    return ['current', 'prepared', 'enabled', 'revoked', 'refused', 'recorded', 'received', 'changed', 'full']
      .includes(x.status) && view(x.view);
  }
  function codec(name, check) {
    return { mode: 'strict', typeSymbol: pkg + '#' + name, create: () => ({
      parse(value) { if (!check(value)) throw Error('Unsupported notice'); return value; },
    }) };
  }
  const param = (name, check) => ({ name, wire: name, source: 'json', codec: codec(name, check) });
  const wire = { package: pkg, descriptors: [{
    id: pkg + '#' + namespace + '/local', namespace, service: namespace, method: 'local',
    invocation: { kind: 'direct' }, parameters: [param('scope', scope), param('request', request)],
    result: codec('result', result),
  }] };
  if (typeof window === 'undefined') {
    module.exports = { wire, scope, request, unpack, result, digest, uuid, key, kind, time, positive };
    return;
  }

  window.__ModuleLoader__.load({
    id: pkg,
    factory(require) {
      const React = require('react'), h = React.createElement;
      const label = '署名付きの受領票';
      const css = '.tnr{margin:auto;width:min(620px,94vw);max-height:88dvh;overflow:auto;padding:21px;'
        + 'font:14px/1.55 system-ui;color:var(--dsw-alias-label-primary,CanvasText);background:var(--dsw-alias-bg-layer-2,Canvas);'
        + 'border:1px solid #8886;border-radius:18px;overflow-wrap:anywhere;white-space:normal;text-align:left;box-shadow:0 16px 50px #0003}'
        + '.tnr::backdrop{background:#12182666}.tnr h2{font-size:19px}.tnr h3{font-size:15px;margin:14px 0 6px}'
        + '.tnr p,.tnr label{display:block;margin:8px 0}.tnr li{border-top:1px solid #8885;padding:10px 0}'
        + '.tnr code{font-size:12px;word-break:break-all}.tnr aside{padding:12px;background:#568bca17;border-radius:10px}'
        + '.tnr :is(button,input){color:inherit;font:inherit;padding:6px 9px;border-radius:8px;border:1px solid #8887}'
        + '.tnr input:not([type=checkbox]){display:block;width:100%;box-sizing:border-box}.tnr input[type=checkbox]{appearance:auto;margin-right:6px}'
        + '.tnr button{cursor:pointer;margin:4px 6px 2px 0}.tnr button:disabled{opacity:.48;cursor:default}'
        + '.tnr [data-primary]:enabled{background:#175da4;color:white}.tnr [role=alert]{border-left:3px solid #dd9440;padding-left:10px}'
        + '.tnr header{display:flex;justify-content:space-between;align-items:center}.tnr [role=status]{font-weight:600}';
      const notice = {
        off: '未登録です。受信は無効です。',
        prepared: '受取先を作成しました。まだ受信できません。',
        enabled: '公開鍵と照合値が一致しました。ファイルを選んでください。',
        revoked: '登録を取り消しました。旧世代の依頼は受け付けません。',
        received: '受領票を保存しました。作業は開始していません。',
        recorded: 'すでに受領済みです。新しい受領票は作りません。',
        verified: '署名を確認しました。まだ受領していません。',
        unknown: '保存結果が不明です。再送せず、閉じてから受領票を確認してください。',
        unavailable: '作業場所・権限・保存先を確認できません。処理を停止しました。',
        changed: '別の操作で登録や受領票が変わりました。最新の状態を確認してください。',
        full: '受領票が上限に達しました。古い記録は消さずに受領を停止しました。',
        refused: '受領・登録を拒否しました。照合値、署名、対象、期限や再送の有無を確認してください。',
      };
      const info = (title, value, field) => h('div', null, title + '：',
        h('code', { 'data-field': field }, value));
      const button = (text, onClick, disabled, primary) => h('button',
        { type: 'button', onClick, disabled, 'data-primary': primary ? 'yes' : undefined }, text);
      const checkbox = (text, value, change) => h('label', null, h('input',
        { type: 'checkbox', checked: value, onChange: e => change(e.target.checked) }), text);

      function Enroll({ view, busy, send }) {
        const [draft, set] = React.useState({ sender: view.sender ?? '', key: '', pin: '' });
        const [ok, consent] = React.useState(false);
        function input(title, name) {
          return h('label', null, title, h('input', { type: 'text', value: draft[name], maxLength: 100,
            disabled: busy || (name === 'sender' && !!view.sender), autoComplete: 'off', spellCheck: false,
            onChange: e => { set({ ...draft, [name]: e.target.value }); consent(false); } }));
        }
        return h('section', null,
          h('h3', null, '本人の別環境を1つ登録'),
          h('p', null, '秘密鍵は入力しないでください。照合値は、受け取った依頼とは別の信頼できる経路で確認してください。'),
          input('送り元 ID', 'sender'), input('Ed25519 公開鍵（base64url）', 'key'),
          input('別経路の照合値（SHA-256）', 'pin'),
          checkbox('自分の別環境と宛先・世代・公開鍵を照合しました', ok, consent),
          button('照合して登録', () => { consent(false); send('enroll', draft); }, busy || !ok ||
            !uuid(draft.sender) || !key(draft.key) || !digest(draft.pin) || draft.sender === view.receiver, true));
      }

      function install(ctx) {
        const list = ctx.workspaces.list, api = ctx.remote.tobkiriSignedNotices;
        const dismiss = new Set();
        ctx.on('connection/reset', () => { for (const close of dismiss) close(); });

        function Panel({ sessionId, workspace, close }) {
          const scope = { workspaceId: workspace.workspaceId, sessionId };
          const ref = React.useRef(null), alive = React.useRef(false);
          const lock = React.useRef(false), selected = React.useRef(0);
          const [state, update] = React.useState({});
          const [raw, file] = React.useState(null);
          const [revoking, revoke] = React.useState(false);
          const snapshot = React.useSyncExternalStore(React.useCallback(fn => list.subscribe(fn), []), () => list.getSnapshot());
          const active = snapshot.items.some(w => w.workspaceId === scope.workspaceId &&
            w.path === workspace.path && w.sessionIds.includes(sessionId));
          const { busy, view, preview } = state;
          async function send(op, fields = {}) {
            if (lock.current || !active) return;
            lock.current = true;
            update({ ...state, busy: true });
            revoke(false);
            const query = { op, ...view ? { version: view.version } : {},
              ...['inspect', 'preview'].includes(op) ? {} : { confirmed: true }, ...fields };
            let value = { status: ['inspect', 'preview'].includes(op) ? 'unavailable' : 'unknown' };
            try {
              const response = await api.local(scope, query);
              if (response.ok && result(response.value)) value = response.value;
            } catch { /* never replay an uncertain mutation */ }
            if (alive.current) {
              if (value.status !== 'verified') file(null);
              update(value);
            }
            lock.current = false;
          }
          React.useLayoutEffect(() => {
            alive.current = true;
            const modal = ref.current;
            modal.showModal();
            void send('inspect');
            return () => { alive.current = false; selected.current++; modal.close(); };
          }, []);
          async function choose(e) {
            const candidate = e.target.files[0], revision = ++selected.current;
            e.target.value = '';
            update({ view }); file(null);
            if (!candidate) return;
            let text = '';
            try {
              if (candidate.size <= 1024) text = String.fromCharCode(...new Uint8Array(await candidate.arrayBuffer()));
            } catch { /* filenames and file contents are never diagnostics */ }
            if (!alive.current || revision !== selected.current || lock.current) return;
            if (!unpack(text)) file(false);
            else file(text);
          }
          const status = active ? state.status : 'unavailable';
          const alert = ['refused', 'unavailable', 'unknown', 'changed', 'full'].includes(status);
          return h('dialog', { ref, className: 'tnr', 'aria-label': label,
            onCancel: e => { e.preventDefault(); if (!busy) close(); } },
          h('style', null, css),
          h('header', null, h('h2', null, label), button('閉じる', close, busy)),
          h('p', null, 'この作業場所専用の手動受領です。会話への追加、送信、Agent やツールの実行、権限の付与はしません。'),
          h('aside', null, h('strong', null, workspace.title), info('作業場所 ID', workspace.workspaceId, 'workspace'),
            active && view && h(React.Fragment, null, info('受取先 ID', view.receiver, 'receiver'),
              info('世代', String(view.generation), 'generation'), view.sender && info('送り元 ID', view.sender, 'sender'),
              view.pin ? info('登録済み照合値', view.pin, 'pin') : h('strong', null, '受信は無効です'))),
          busy && h('p', { role: 'status' }, '確認中…'),
          !busy && notice[status] && h('p', { role: alert ? 'alert' : 'status' }, notice[status]),
          status === 'off' && button('受取先 ID を作成', () => send('initialize'), busy, true),
          active && view && h(React.Fragment, null,
            !view.pin ? h(Enroll, { view, busy, send, key: view.version }) : h('section', null,
              h('h3', null, 'ファイルから確認'),
              h('label', null, '署名ファイル（1 KiB まで）', h('input',
                { type: 'file', accept: '.dshmsg', disabled: busy, onChange: choose })),
              raw === false && h('p', { role: 'alert' }, '対応する形式のファイルではありません。'),
              raw && !preview && button('署名を検証', () => send('preview', { raw }), busy, true),
              raw && preview && h('aside', null, h('strong', null, kinds[preview.code]),
                info('受領期限', new Date(preview.at).toLocaleString('ja-JP')),
                info('内容の SHA-256', preview.digest),
                button('この1件を受領', () => send('accept', { raw }), busy, true)),
              revoking ? h('div', null, h('p', null, '旧世代の署名を無効にし、受領記録は保持します。'),
                button('この登録の取消を確定', () => send('revoke'), busy),
                button('戻る', () => revoke(false), busy))
                : button('登録を取り消す', () => revoke(true), busy)),
            h('h3', null, '受領済み ' + view.total + ' 件（直近5件）'),
            h('ul', null, view.latest.map(row => h('li', { key: row.digest },
              h('strong', null, kinds[row.code]), ' · 世代 ' + row.generation + ' · ' + new Date(row.at).toLocaleString('ja-JP'),
              info('内容の SHA-256', row.digest))))));
        }

        function Entry({ sessionId }) {
          const [opened, set] = React.useState(null);
          React.useLayoutEffect(() => {
            const close = () => set(null);
            dismiss.add(close);
            return () => dismiss.delete(close);
          }, [sessionId]);
          function show() {
            const matches = list.getSnapshot().items.filter(w => w.sessionIds.includes(sessionId));
            if (matches.length === 1 && uuid(matches[0].workspaceId)) set({ sessionId, workspace: matches[0] });
          }
          return h(React.Fragment, null, button('受領票を確認・登録', show),
            opened?.sessionId === sessionId && h(Panel, { ...opened, close: () => set(null) }));
        }
        ctx.remoteAccess.whenAccess(namespace + '/local', function* () {
          yield ctx.slots.inject('conversation.session.panel.section', () => ctx.slots.register({
            name: 'conversation.session.panel.section', id: 'tobkiri-notice-receipts', order: 123, label: () => label,
          }, Entry));
        });
      }
      return { inject: ['remote'], async apply(ctx) {
        if (!ctx.remote.$host.isLoopback) return;
        await ctx.remote.$mount(wire);
        ctx.inject(['remote', 'remote.tobkiriSignedNotices', 'remoteAccess', 'workspaces', 'slots'], install);
      } };
    },
  });
})();
