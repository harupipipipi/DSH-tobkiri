// Browser and Host share the same closed, bounded projection and Typert contract.
(() => {
  const pkg = 'dsh-tobkiri-local-history', namespace = 'tobkiriLocalHistory';
  const version = 'rumi.conversation-store.v1';
  const encoder = new TextEncoder();
  const bytes = x => encoder.encode(x).byteLength;
  const maxFile = 16 * 1024 * 1024;
  const id = x => typeof x === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(x);
  const tag = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
  const exact = (x, keys) => x && typeof x === 'object' && !Array.isArray(x) &&
    Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));
  function check(ok) { if (!ok) throw Error('Invalid local history'); }
  async function digest(value) {
    const hash = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(value)));
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  }

  // The owner stores every branch in ONE file. Walk its JSON syntax once, but
  // leave scalar values as spans. Never decode an unselected message body,
  // credential, tool trace, widget or project configuration into the preview.
  function syntax(text) {
    let i = 0, count = 0;
    const atom = /null|true|false|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[Ee][+-]?\d+)?/y;
    const space = () => { while (i < text.length && ' \t\r\n'.includes(text[i])) i++; };
    function string() {
      check(text[i++] === '"');
      while (i < text.length) {
        const ch = text[i++];
        if (ch === '"') return;
        check(ch >= ' ');
        if (ch !== '\\') continue;
        const code = text[i++];
        if (code === 'u') {
          check(/^[0-9a-f]{4}$/i.test(text.slice(i, i + 4)));
          i += 4;
        } else check('"\\/bfnrt'.includes(code));
      }
      check(false);
    }
    function value(depth) {
      check(depth < 40 && ++count <= 300000);
      space();
      const start = i, head = text[i];
      if (head === '{' || head === '[') {
        const map = head === '{', end = map ? '}' : ']';
        const children = map ? new Map() : [];
        i++; space();
        if (text[i] !== end) {
          for (;;) {
            if (map) {
              const key = i;
              string();
              check(i - key <= 512);
              const name = JSON.parse(text.slice(key, i));
              space();
              check(text[i++] === ':' && !children.has(name));
              children.set(name, value(depth + 1));
            } else children.push(value(depth + 1));
            space();
            if (text[i] === end) break;
            check(text[i++] === ',');
            space();
          }
        }
        i++;
        return children;
      }
      if (head === '"') string();
      else {
        atom.lastIndex = i;
        check(atom.test(text));
        i = atom.lastIndex;
      }
      return { start, end: i };
    }
    const root = value(0);
    space();
    check(i === text.length);
    return { root, scalar(node) {
      check(Number.isInteger(node?.start));
      return JSON.parse(text.slice(node.start, node.end));
    } };
  }

  function safe(text, limit) {
    check(typeof text === 'string' && text.trim() && bytes(text) <= limit &&
      !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(text));
    // Never keep the middle of a multi-line key block after suppressing its header.
    check(!/-----\s*(?:BEGIN|END) [^-]*PRIVATE KEY/i.test(text));
    const secret = /(?:\b(?:bearer|basic)\s+\S+|(?:api[_ -]?key|token|password|secret|cookie|authorization|credential)\s*[:=]|\b(?:sk-|ghp_|github_pat_|AKIA)[a-zA-Z0-9_-]{6,})/i;
    return text.replace(/\r\n?/g, '\n').replaceAll(String.fromCharCode(96), '｀')
      .replaceAll('<', '＜').replaceAll('>', '＞').split('\n').map(line => secret.test(line)
        ? '〔機密情報の可能性がある行を省略〕' : line.replace(/(?:\b[a-z][a-z0-9+.-]*:\/\/|javascript:|data:)\S+/gi, '〔リンク省略〕')).join('\n');
  }
  function title(text) {
    const clean = safe(text, 2048).replace(/\s+/g, ' ').trim();
    let out = '移行記録: ';
    for (const ch of clean) {
      if (bytes(out + ch) > 80) break;
      out += ch;
    }
    return out.trimEnd();
  }

  // Only small, non-interlaced, 8-bit RGB(A) PNGs. No metadata, animation,
  // trailing payloads, file paths or network references. DSH decodes each
  // candidate before saving any of them.
  function png(base64) {
    check(typeof base64 === 'string' && base64.length <= 174764 && /^[A-Za-z0-9+/]+={0,2}$/.test(base64));
    const raw = atob(base64);
    check(raw.length <= 131072 && btoa(raw) === base64 && raw.startsWith('\x89PNG\r\n\x1a\n'));
    const v = new DataView(Uint8Array.from(raw, c => c.charCodeAt(0)).buffer);
    let pos = 8, blocks = 0;
    while (pos + 12 <= raw.length && ++blocks <= 128) {
      const size = v.getUint32(pos), type = raw.slice(pos + 4, pos + 8);
      const end = pos + 8 + size;
      check(end + 4 <= raw.length);
      let crc = -1;
      for (let j = pos + 4; j < end; j++) {
        crc ^= raw.charCodeAt(j);
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
      }
      check(((~crc) >>> 0) === v.getUint32(end));
      if (pos === 8) {
        check(type === 'IHDR' && size === 13 && v.getUint32(16) > 0 && v.getUint32(16) <= 1024 &&
          v.getUint32(20) > 0 && v.getUint32(20) <= 1024 && v.getUint8(24) === 8 &&
          [2, 6].includes(v.getUint8(25)) && raw.slice(26, 29) === '\0\0\0');
      } else if (type === 'IEND') {
        check(size === 0 && end + 4 === raw.length && blocks >= 3);
        return;
      } else check(type === 'IDAT' && size > 0);
      pos = end + 4;
    }
    check(false);
  }

  function validate(plan) {
    check(exact(plan, ['source', 'title', 'rows', 'offBranch']) && tag(plan.source) &&
      safe(plan.title, 80) === plan.title && plan.title.startsWith('移行記録: ') &&
      Array.isArray(plan.rows) && plan.rows.length >= 2 && plan.rows.length <= 600 && plan.rows.length % 2 === 0 &&
      Number.isSafeInteger(plan.offBranch) && plan.offBranch >= 0 && plan.offBranch <= 10000 &&
      bytes(JSON.stringify(plan)) <= 512 * 1024);
    const ids = new Set(), positions = new Set();
    let images = 0;
    for (const [i, row] of plan.rows.entries()) {
      check(exact(row, ['ref', 'pos', 'text', 'images', 'missing']) && tag(row.ref) && !ids.has(row.ref) &&
        Number.isSafeInteger(row.pos) && row.pos >= 1 && row.pos <= 10000 && !positions.has(row.pos) &&
        safe(row.text, 16384) === row.text && Array.isArray(row.images) &&
        Number.isInteger(row.missing) && row.missing >= 0 && row.missing + row.images.length <= (i % 2 ? 0 : 2));
      ids.add(row.ref); positions.add(row.pos);
      check((images += row.images.length) <= 4);
      row.images.forEach(png);
    }
    return plan;
  }

  function projectContent(message, scalar, isUser) {
    const empty = field => field === undefined || (Array.isArray(field) ? !field.length : scalar(field) === null);
    check(scalar(message.get('status')) === 'complete' && empty(message.get('parts')) &&
      empty(message.get('widget')) && empty(message.get('attachments')));
    const meta = message.get('metadata');
    if (meta instanceof Map) check(empty(meta.get('attachments')));
    const content = message.get('content'), images = [];
    let text = '', missing = 0;
    if (!Array.isArray(content)) text = scalar(content);
    else for (const [i, item] of content.entries()) {
      check(item instanceof Map && item.size === 2);
      const type = scalar(item.get('type'));
      if (type === 'text') {
        const line = scalar(item.get('text'));
        check(typeof line === 'string' && !images.length && !missing);
        text += line;
      } else {
        check(type === 'image_url' && isUser && i > 0 && images.length + missing < 2);
        const field = item.get('image_url');
        check(field instanceof Map && field.size === 1);
        const url = scalar(field.get('url'));
        if (url === null || url === '') missing++;
        else {
          const prefix = 'data:image/png;base64,';
          check(typeof url === 'string' && url.startsWith(prefix));
          images.push(url.slice(prefix.length));
        }
      }
    }
    return { text: safe(text, 16384), images, missing };
  }

  function index(text) {
    check(bytes(text) <= maxFile);
    const { root, scalar } = syntax(text);
    const profile = scalar(root.get('profile_id'));
    const conversations = root.get('conversations');
    check(scalar(root.get('version')) === version && id(profile) &&
      conversations instanceof Map && conversations.size && conversations.size <= 1000);
    return Array.from(conversations, ([key, row]) => {
      try {
        check(id(key) && scalar(row.get('id')) === key);
        const name = title(scalar(row.get('title')));
        const messages = row.get('messages'), current = scalar(row.get('current_node_id'));
        check(Array.isArray(messages) && messages.length <= 10000 && id(current));
        const nodes = new Map();
        for (const [i, message] of messages.entries()) {
          const token = scalar(message.get('id')), parent = scalar(message.get('parent_id'));
          check(id(token) && !nodes.has(token) && (parent === null || id(parent)));
          nodes.set(token, { message, token, parent, pos: i + 1 });
        }
        // Same selection as Tobkiri saved_messages.py: legacy parentless
        // logs use the prefix; a tree follows current_node_id to its root.
        const ordered = Array.from(nodes.values()), selected = [], seen = new Set();
        check(nodes.has(current));
        if (ordered.every(node => node.parent === null)) selected.push(...ordered.slice(0, nodes.get(current).pos));
        else {
          for (let token = current; token !== null;) {
            check(nodes.has(token) && !seen.has(token));
            seen.add(token);
            const node = nodes.get(token);
            selected.push(node);
            token = node.parent;
          }
          selected.reverse();
        }
        check(selected.length >= 2 && selected.length <= 600 && selected.length % 2 === 0);
        return { name, count: selected.length, async preview(stillSelected = () => true) {
          const source = await digest([version, profile, key]);
          check(stillSelected());
          const rows = [];
          for (const [i, { message, token, pos }] of selected.entries()) {
            check(scalar(message.get('role')) === (i % 2 ? 'assistant' : 'user'));
            const ref = await digest([source, token]);
            check(stillSelected()); // Selection may have changed during the digest. Do not decode the old body.
            rows.push({ ref, pos, ...projectContent(message, scalar, i % 2 === 0) });
          }
          return validate({ source, title: name, rows, offBranch: messages.length - rows.length });
        } };
      } catch { return null; }
    });
  }

  function codec(name, test) {
    return { mode: 'strict', typeSymbol: pkg + '#' + name,
      create: () => ({ parse(value) { check(test(value)); return value; } }) };
  }
  function param(name, test) {
    return { source: 'json', name, wire: name, codec: codec(name, test) };
  }
  const mode = value => typeof value === 'string' && /^(read-only|workspace-write):[a-f0-9]{64}$/.test(value);
  const states = ['saved', 'existing', 'detached', 'unconfirmed', 'refused'];
  function method(name, extra, result) {
    return { id: pkg + '#' + namespace + '/' + name, namespace, service: namespace, method: name,
      invocation: { kind: 'direct' }, parameters: [param('workspaceId', id), ...extra], result };
  }
  const wire = { package: pkg, descriptors: [
    method('policy', [], codec('permission', value => mode(value) || value === 'blocked')),
    method('migrate', [param('plan', validate), param('expected', mode),
      param('consent', value => value === 'import-selected-branch')],
    codec('outcome', value => exact(value, ['status', 'sessionId']) && states.includes(value.status) &&
      (value.sessionId === null || id(value.sessionId)))),
  ] };
  if (typeof window === 'undefined') { module.exports = { index, validate, wire }; return; }

  window.__ModuleLoader__.load({
    id: pkg,
    factory(require) {
      const React = require('react');
      const h = React.createElement;
      const label = 'Tobkiri のローカル履歴を移行';
      const results = {
        saved: '新しい会話に保存しました。ワークスペースの一覧から開き、続きはご自身で入力してください。',
        existing: '同じ移行 ID がすでにあります。出所・完了状態は不明です。既存の会話を開いたり再作成したりしていません。',
        detached: '会話の保存後、ワークスペースへの登録を確認できません。未分類の会話も確認してください。',
        unconfirmed: '保存結果は未確認です。会話の一部や画像が残った可能性があります。一覧を確認してください。',
        refused: '形式・保存先・権限を確認できません。この操作では移行していません。',
      };
      const css = '.tlh{margin:auto;box-sizing:border-box;width:min(620px,93vw);max-height:88dvh;overflow:auto;'
        + 'background:var(--dsw-alias-bg-layer-2,Canvas);color:var(--dsw-alias-label-primary,CanvasText);'
        + 'border:1px solid #8886;border-radius:18px;padding:20px;box-shadow:0 18px 70px #0003;'
        + 'font:14px/1.6 system-ui;overflow-wrap:anywhere;white-space:normal;text-align:left}'
        + '.tlh::backdrop{background:#10182066}.tlh h2{font-size:19px;margin:0}.tlh p{margin:9px 0}'
        + '.tlh input,.tlh select{max-width:100%}.tlh input[type=checkbox]{appearance:auto;margin-right:8px}'
        + '.tlh button,.tlh select,.tlh input::file-selector-button{cursor:pointer;color:inherit;font:inherit;'
        + 'background:transparent;border:1px solid #8886;border-radius:8px;padding:6px 10px}'
        + '.tlh select{display:block;width:100%;background:Canvas;color:CanvasText}.tlh button:disabled{opacity:.48;cursor:default}'
        + '.tlh article{max-height:26dvh;overflow:auto;background:#8495aa16;border-radius:10px;padding:10px}'
        + '.tlh pre{white-space:pre-wrap;margin:2px 0 10px}.tlh summary{cursor:pointer}.tlh label{display:block;margin:10px 0}'
        + '.tlh footer{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;margin-top:14px}'
        + '.tlh footer button+button:not(:disabled){background:#165bc2;color:white}';

      const imageSrc = data => 'data:image/png;base64,' + data;

      function Review({ plan }) {
        return h(React.Fragment, null,
          h('p', null, h('strong', null, plan.title)),
          h('p', null, '選択中の枝 ' + plan.rows.length + ' 件（末尾は元の位置 ' +
            plan.rows.at(-1).pos + '）。対象外の枝・後続 ' + plan.offBranch + ' 件。'),
          h('p', null, '静止 PNG ' + plan.rows.reduce((n, r) => n + r.images.length, 0) +
            ' 件、欠損 ' + plan.rows.reduce((n, r) => n + r.missing, 0) + ' 件。'),
          h('details', null, h('summary', null, '取り込む発言・元の位置・添付を確認'),
            h('article', { tabIndex: 0 }, plan.rows.map((r, i) => h('div', { key: r.ref },
              h('strong', null, i + 1 + (i % 2 ? ' · 応答' : ' · ユーザー') + ' · 元の位置 ' + r.pos +
                (r.images.length ? ' · PNG ' + r.images.length : '') + (r.missing ? ' · 欠損 ' + r.missing : '')),
              h('pre', null, r.text),
              r.images.map((data, j) => h('img', { key: j, src: imageSrc(data),
                alt: '発言 ' + (i + 1) + ' の静止 PNG ' + (j + 1), style: { maxWidth: '100%', maxHeight: '12rem' } })))))),
          h('p', null, '本文は未信頼の引用です。ツール履歴、承認、設定は移しません。続きを送ると本文・画像は自分のモデルに渡るため、機密情報を確認してください。'),
          h('p', null, '会話・添付の保存領域は同じ DSH ホームの他のプロファイルと共有される場合があります。'),
          h('p', null, '同一プロファイルでは同じ会話を再登録できません。途中で失敗すると会話や画像のみが残ることがあります。'));
      }

      function install(ctx) {
        let show, interrupt;
        const list = ctx.workspaces.list;
        const connection = ctx.connection.generation;
        const current = target => connection.getSnapshot()?.id === target.epoch &&
          list.getSnapshot().items.some(item => item.workspaceId === target.workspaceId &&
            item.path === target.path && item.title === target.title);
        const service = ctx.remote.tobkiriLocalHistory;
        function Dialog({ destination, close }) {
          const ref = React.useRef(null), generation = React.useRef(0), lock = React.useRef(false);
          const closed = React.useRef(false);
          const [access, setAccess] = React.useState(null), [choices, setChoices] = React.useState([]);
          const [state, setState] = React.useState({}), [checked, approve] = React.useState(false);
          const { busy, plan, outcome, error } = state;
          const open = () => !closed.current && current(destination);
          const active = open();
          const valid = turn => generation.current === turn && open();
          function dismiss() {
            if (busy) return;
            closed.current = true;
            generation.current++;
            close();
          }
          React.useLayoutEffect(() => {
            const dialog = ref.current;
            dialog.showModal();
            let live = true;
            closed.current = false;
            const invalidate = () => {
              if (!live) return;
              live = false;
              closed.current = true;
              generation.current++;
              if (!lock.current) return close();
              // Discard the old workspace and transcript on reset. A committed
              // write may outlive its reply, so do not silently clear the warning.
              setState({ interrupted: true, outcome: { status: 'unconfirmed' } });
            };
            // A reset is only emitted on establishment. Watch loss immediately;
            // an identical workspace reappearing must not revive the old preview.
            interrupt = invalidate;
            const watch = () => { if (!lock.current && !current(destination)) invalidate(); };
            const offConnection = connection.subscribe(watch), offList = list.subscribe(watch);
            watch();
            if (live) void service.policy(destination.workspaceId).then(reply => {
              if (live && open()) setAccess(reply.ok ? reply.value : 'blocked');
            }, () => { if (live && open()) setAccess('blocked'); });
            return () => {
              if (interrupt === invalidate) interrupt = undefined;
              live = false; closed.current = true; generation.current++;
              offConnection(); offList(); dialog.close();
            };
          }, []);
          async function select(event) {
            if (lock.current || !open()) return;
            const turn = ++generation.current;
            const file = event.target.files[0];
            event.target.value = '';
            approve(false); setChoices([]); setState({});
            if (!file) return;
            try {
              check(file.size > 0 && file.size <= maxFile);
              const buffer = await file.arrayBuffer();
              if (valid(turn)) setChoices(index(new TextDecoder('utf-8', { fatal: true }).decode(buffer)));
            } catch {
              if (valid(turn)) setState({ error: '本人用 v1 の JSON（16 MiB まで）を確認してください。' });
            }
          }
          async function inspect(event) {
            if (lock.current || !open()) return;
            const turn = ++generation.current;
            const value = event.target.value;
            approve(false); setState({});
            if (!value) return;
            try {
              const plan = await choices[Number(value)].preview(() => valid(turn));
              for (const data of plan.rows.flatMap(row => row.images)) {
                if (!valid(turn)) return;
                const image = new Image();
                image.src = imageSrc(data);
                await image.decode();
              }
              if (valid(turn)) setState({ plan, turn });
            } catch {
              if (valid(turn)) setState({ error: 'この会話の発言・添付・容量を確認できません。他の会話を選択できます。' });
            }
          }
          async function save() {
            if (!checked || !active || !plan || lock.current || !valid(state.turn)) return;
            lock.current = true;
            const turn = ++generation.current;
            setState({ busy: true }); setChoices([]); approve(false);
            let outcome = { status: 'unconfirmed' };
            try {
              const reply = await service.migrate(destination.workspaceId, plan, access, 'import-selected-branch');
              if (reply.ok) outcome = reply.value;
            } catch { /* Never retry in the background. */ }
            if (generation.current === turn) setState({ outcome });
          }
          return h('dialog', { ref, className: 'tlh', 'aria-label': label, onCancel: e => {
            e.preventDefault();
            dismiss();
          } }, h('style', null, css), h('h2', null, label),
          !state.interrupted && h('p', null, '移行先：', h('strong', null, destination.title), ' · ', destination.path),
          outcome ? h('p', { role: 'status' }, results[outcome.status],
            outcome.sessionId && ' ID: ' + outcome.sessionId,
            ['existing', 'detached'].includes(outcome.status) && ' 添付画像が残っている場合があります。')
            : busy ? h('p', { role: 'status' }, '保存中…')
              : !active || access === 'blocked' ? h('p', { role: 'alert' },
                '移行先と通常の権限が一致することを確認できないため移行できません。設定は変更していません。')
                : !access ? h('p', { role: 'status' }, '権限を確認中…')
                  : h(React.Fragment, null,
                    h('p', null, '移行先の権限：', access.startsWith('read-only:') ? '読み取り専用' : '作業場所内で書き込み', '（承認は確認制）'),
                    h('label', null, '本人用 conversations.json を選択（16 MiB まで）',
                      h('input', { type: 'file', accept: '.json,application/json', onChange: select })),
                    choices.length > 0 && h('label', null, '会話を選択（保存済みの枝だけ）',
                      h('select', { defaultValue: '', onChange: inspect, 'aria-label': '移行元の会話' },
                        h('option', { value: '' }, '選択してください'),
                        choices.map((item, i) => h('option', { key: i, value: String(i), disabled: !item },
                          (i + 1) + '. ' + (item ? item.name + ' · ' + item.count + ' 件' : '形式不正または対象外'))))),
                    error && h('p', { role: 'alert' }, error),
                    plan && h(Review, { plan }),
                    plan && h('label', null, h('input', { type: 'checkbox', checked, onChange: e => approve(e.target.checked) }),
                      '選択した枝と添付をこの作業場所に新規保存することを確認しました。')),
          h('footer', null, h('button', { type: 'button', disabled: !!busy, onClick: dismiss }, outcome ? '閉じる' : 'キャンセル'),
            !outcome && h('button', { type: 'button', disabled: !active || !plan || !checked || !!busy, onClick: save }, '選択した枝を移行')));
        }
        function Overlay() {
          const [destination, set] = React.useState(null);
          React.useLayoutEffect(() => { show = set; return () => { show = undefined; }; }, []);
          return destination && h(Dialog, { destination, close: () => set(null), key: destination.epoch + ':' + destination.workspaceId });
        }
        ctx.remoteAccess.whenAccess(namespace + '/migrate', function* () {
          yield ctx.slots.inject('shell.overlay', () => ctx.slots.register({
            name: 'shell.overlay', id: 'tobkiri-local-history',
          }, Overlay));
          yield ctx.contextMenus.register({
            id: 'tobkiri.local-history.workspace', target: 'workspace', order: 186,
            observe: () => [list, connection],
            resolve: ({ workspaceId }) => {
              const epoch = connection.getSnapshot()?.id;
              const match = list.getSnapshot().items.find(entry => entry.workspaceId === workspaceId);
              if (!match || !Number.isSafeInteger(epoch)) return [];
              const destination = { workspaceId, title: match.title, path: match.path, epoch };
              return [{ id: 'migrateLocalHistory', label: label + '…',
                run: () => { if (current(destination)) show?.(destination); } }];
            },
          });
        });
        ctx.on('connection/reset', () => interrupt?.());
      }
      return { inject: ['remote'], async apply(ctx) {
        if (!ctx.remote.$host.isLoopback) return;
        await ctx.remote.$mount(wire);
        ctx.inject(['connection', 'remote', 'remote.tobkiriLocalHistory', 'remoteAccess', 'workspaces', 'slots', 'contextMenus'], install);
      } };
    },
  });
})();
