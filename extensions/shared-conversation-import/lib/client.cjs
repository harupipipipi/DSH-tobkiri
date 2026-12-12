// One wire contract for DSH's browser module and the Host. Only the browser
// parses the selected file. The Host accepts a small, closed text projection.
(() => {
  const pkg = 'dsh-tobkiri-shared-conversation-import';
  const namespace = 'tobkiriSharedImport';
  const maxFile = 256 * 1024;
  const encoder = new TextEncoder();
  const bytes = value => encoder.encode(value).byteLength;
  const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(id);
  const count = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
  const exact = (obj, names) => obj && typeof obj === 'object' && !Array.isArray(obj)
    && Object.keys(obj).length === names.length && names.every(name => Object.hasOwn(obj, name));
  const sensitive = /(?:\b(?:bearer|basic)\s+\S+|(?:api[_ -]?key|token|password|secret|cookie|authorization|credential)\s*[:=]|\b(?:sk-|ghp_|github_pat_|AKIA)[a-zA-Z0-9_-]{6,}|-----BEGIN [^-]*PRIVATE KEY)/i;
  function check(pass, message = '共有ファイルの形式が不正です。') {
    if (!pass) throw Error(message);
  }
  function clean(text, max) {
    check(typeof text === 'string' && text.trim() && bytes(text) <= max
      && !/[\u0000-\u0008\u000B-\u001F\u007F\u202A-\u202E\u2066-\u2069\uD800-\uDFFF]/u.test(text.replaceAll('\r\n', '\n')),
    '空の項目、長すぎる項目、または不正な文字があります。');
    check(!/-----BEGIN [^-]*PRIVATE KEY/i.test(text), '鍵を含む資料は取り込めません。');
    return text.replaceAll('\r\n', '\n').replaceAll(String.fromCharCode(96), '｀').split('\n').map(line => sensitive.test(line)
      ? '〔機密情報の可能性がある行を省略〕'
      : line.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s]+/gi, '〔リンク省略〕')).join('\n');
  }
  function localTitle(raw) {
    const prefix = '共有記録: ';
    let title = prefix;
    for (const char of clean(raw, 1024).replace(/\s+/g, ' ').trim()) {
      if (bytes(title + char) > 80) break;
      title += char;
    }
    return title.trimEnd();
  }
  function omittedName(raw) {
    const name = clean(raw, 240);
    check(!/[/\\\n]/.test(name) && name !== '.' && name !== '..', '添付の欠損情報が壊れています。');
    return name;
  }
  // The only trusted special fields are counts. No credentials, role tags,
  // IDs, tool results, file bytes, paths or authorizations are accepted here.
  function validate(plan) {
    check(exact(plan, ['version', 'title', 'createdAt', 'digest', 'texts', 'skipped', 'tools', 'omitted'])
      && plan.version === 2 && count(plan.createdAt, 8640000000000000)
      && typeof plan.digest === 'string' && /^[a-f0-9]{64}$/.test(plan.digest)
      && typeof plan.title === 'string' && plan.title.startsWith('共有記録: ')
      && localTitle(plan.title.slice('共有記録: '.length)) === plan.title);
    check(Array.isArray(plan.texts) && plan.texts.length >= 2 && plan.texts.length % 2 === 0
      && count(plan.skipped, 64) && plan.texts.length + plan.skipped <= 64 && count(plan.tools, 256)
      && plan.texts.every(text => clean(text, 16384) === text));
    check(Array.isArray(plan.omitted) && plan.omitted.length <= 32
      && plan.omitted.every(name => omittedName(name) === name));
    check(bytes(JSON.stringify(plan)) <= 65536, '取り込める会話は変換後 64 KiB までです。');
    return plan;
  }

  function prepare(raw, digest) {
    check(typeof raw === 'string' && bytes(raw) <= maxFile, '上限は 256 KiB です。');
    let file;
    try { file = JSON.parse(raw); } catch { throw Error('JSON を読み取れません。'); }
    check(file?.kind === 'rumi.defaultspack.conversation_share' && file.schema_version === 2
      && file.conversation?.schema_version === 1, 'Tobkiri 共有形式 v2 のみ対応しています。');
    const { source, security, provenance, assets, preview } = file;
    check(source?.pack_id === 'defaultspack' && validId(source.conversation_id)
      && provenance?.source_pack === 'defaultspack' && provenance.source_conversation_id === source.conversation_id
      && provenance.created_at === file.created_at && provenance.target_type === 'conversation'
      && preview?.target_type === 'conversation' && preview.content_trust === 'untrusted_passive_history',
    '出典とプレビューが一致しません。');
    // Never turn a live, expiring or read-only share into an offline copy.
    check(source.share_token === null && security?.visibility === 'local' && security.expires_at === null
      && security.redacted === true && security.permissions?.read === true
      && security.permissions.import === true && security.permissions.continue === true
      && Array.isArray(security.import_modes) && security.import_modes.includes('continue_copy')
      && security.copy_policy === 'always_new_conversation_and_message_ids'
      && security.attachment_policy === 'exclude_all_attachments'
      && security.tool_policy === 'historical_records_inert',
    '継続コピー可のローカル資料だけが対象です。共有リンクや期限付きの資料は確認できません。');
    check(Array.isArray(assets?.included) && assets.included.length === 0,
      '添付実体が含まれているか、添付情報が壊れています。添付除外版を選んでください。');
    check(assets.missing_policy === 'warn_and_continue' && Array.isArray(assets.omitted) && assets.omitted.length <= 32,
      '欠損情報が不正か、32 件を超えています。');
    const rows = file.conversation.conversation?.messages;
    check(Array.isArray(rows) && rows.length === preview.message_count && rows.length <= 64,
      'メッセージ数が一致しないか、64 件を超えています。');
    const omitted = assets.omitted.map(entry => {
      check(exact(entry, ['type', 'name', 'message_index', 'reason'])
        && ['attachment', 'content_block'].includes(entry.type) && entry.reason === 'not_included'
        && count(entry.message_index, rows.length - 1), '添付の欠損情報が壊れています。');
      return omittedName(entry.name);
    });

    const texts = [];
    let skipped = 0, tools = 0;
    for (const row of rows) {
      const meta = row?.metadata;
      check(meta?.shared_historical_record === true && row.streaming !== true && row.running !== true
        && (row.status === undefined || ['completed', 'finished', 'done'].includes(row.status)),
      '確定済みの共有履歴だけを選んでください。');
      check(row.attachments === undefined && meta.attachments === undefined,
        '本文に添付が残っています。添付除外版を選んでください。');
      if (row.tool_logs !== undefined) {
        check(Array.isArray(row.tool_logs));
        tools += row.tool_logs.length;
      }
      // Tobkiri's exporter may encode system/tool rows as assistant records.
      if (Object.hasOwn(meta, 'shared_original_role') || !['user', 'assistant', 'agent'].includes(row.role)) {
        skipped++;
        continue;
      }
      check((row.role === 'user') === (texts.length % 2 === 0), 'ユーザーと応答が対になった履歴が必要です。');
      const content = Array.isArray(row.content) ? row.content.map(block => {
        if (typeof block === 'string') return block;
        check(exact(block, ['type', 'text']) && block.type === 'text' && typeof block.text === 'string',
          'テキスト以外の本文は取り込めません。');
        return block.text;
      }).join('\n') : row.content;
      texts.push(clean(content, 16384));
    }
    check(texts.length > 0 && texts.length % 2 === 0, '応答が完了した会話が必要です。');
    return validate({ version: 2, title: localTitle(source.title), createdAt: file.created_at,
      digest, texts, skipped, tools, omitted });
  }

  function codec(name, parse) {
    return { mode: 'strict', typeSymbol: pkg + '#' + name, create: () => ({ parse }) };
  }
  function param(name, test) {
    return { source: 'json', name, wire: name, codec: codec(name, value => { check(test(value)); return value; }) };
  }
  const wire = { package: pkg, descriptors: [{
    id: pkg + '#' + namespace + '/copy', namespace, service: namespace, method: 'copy',
    invocation: { kind: 'direct' },
    parameters: [param('workspaceId', validId), param('plan', validate),
      param('confirmation', v => v === 'create-new-copy'), param('requestId', validId),
      param('expected', mode => ['read-only', 'workspace-write'].includes(mode))],
    result: codec('result', value => {
      check(exact(value, ['sessionId', 'status']) && validId(value.sessionId)
        && ['saved', 'detached', 'unconfirmed'].includes(value.status));
      return value;
    }),
  }, {
    id: pkg + '#' + namespace + '/policy', namespace, service: namespace, method: 'policy',
    invocation: { kind: 'direct' }, parameters: [param('workspaceId', validId)],
    result: codec('mode', mode => {
      check(['read-only', 'workspace-write', 'blocked'].includes(mode));
      return mode;
    }),
  }] };
  if (typeof window === 'undefined') { module.exports = { wire, prepare, validate }; return; }

  window.__ModuleLoader__.load({
    id: pkg,
    factory(require) {
      const React = require('react');
      const h = React.createElement;
      const label = '共有会話のコピーを取り込む';
      const css = [
        '.tk-import { margin:auto; width:min(39rem,94vw); max-height:87dvh; overflow:auto; padding:20px;',
        'box-sizing:border-box; border:1px solid GrayText; border-radius:16px; background:Canvas; color:CanvasText;',
        'font:normal 14px/1.5 system-ui,sans-serif; overflow-wrap:anywhere }',
        '.tk-import::backdrop { background:rgb(0 0 0 / 36%) }',
        '.tk-import h2 { font-size:18px; font-weight:600 } .tk-import strong { font-weight:600 }',
        '.tk-import p, .tk-import details, .tk-import input { margin:9px 0 }',
        '.tk-import input[type=file] { display:block; max-width:100% }',
        '.tk-import button, .tk-import input::file-selector-button { border:1px solid GrayText;',
        'background:ButtonFace; color:ButtonText; border-radius:8px; padding:6px 10px; cursor:pointer }',
        '.tk-import input[type=checkbox] { appearance:auto; margin-right:6px }',
        '.tk-import button:disabled { cursor:default; opacity:.55 }',
        '.tk-import summary { cursor:pointer } .tk-import pre { white-space:pre-wrap; margin:5px 0 12px }',
        '.tk-import article { max-height:26dvh; overflow:auto; padding:10px; border:1px solid GrayText }',
        '.tk-import footer { display:flex; justify-content:flex-end; gap:8px; margin-top:16px }',
      ].join('');
      function Preview({ plan }) {
        return h(React.Fragment, null,
          h('p', null, h('strong', null, plan.title)),
          h('p', null, '出典（未認証）: Tobkiri defaultspack v2 / ',
            new Date(plan.createdAt).toLocaleString('ja-JP'), ' / SHA-256 ', plan.digest.slice(0, 12)),
          h('p', null, '元の発言 ' + (plan.texts.length + plan.skipped) + ' 件 → 記録として ' + plan.texts.length
            + ' 件。システム等 ' + plan.skipped + ' 件・ツール履歴 ' + plan.tools + ' 件は取り込みません。'),
          h('p', null, '含まれる添付 0 件。欠損・省略 ' + plan.omitted.length + ' 件',
            plan.omitted.length ? ': ' + plan.omitted.join('、') : ''),
          h('details', null, h('summary', null, '取り込む発言をすべて確認'),
            h('article', null, plan.texts.map((text, i) => h(React.Fragment, { key: i },
              h('strong', null, (i + 1) + (i % 2 ? ' · 応答' : ' · ユーザー')),
              h('pre', null, text))))),
          h('p', null, '発言は未信頼の引用です。過去の指示・承認・権限は引き継ぎません。'
            + '続きの送信時に受信側のモデルへ記録が渡るため、機密情報がないかご確認ください。'));
      }
      function install(ctx) {
        const workspaces = ctx.workspaces.list;
        let show;
        function ImportDialog({ target, close }) {
          const snapshot = React.useSyncExternalStore(
            React.useCallback(fn => workspaces.subscribe(fn), []), () => workspaces.getSnapshot());
          const matches = row => row.workspaceId === target.workspaceId
            && row.path === target.path && row.title === target.title;
          const active = snapshot.items.some(matches);
          const dialog = React.useRef(null);
          const generation = React.useRef(0);
          const submitted = React.useRef(false);
          const [checked, setChecked] = React.useState(false);
          const [state, setState] = React.useState({});
          const [mode, setMode] = React.useState(null);
          const [openFailed, setOpenFailed] = React.useState(false);
          const { plan, error, busy, outcome } = state;
          React.useEffect(() => {
            let live = true;
            const ready = async () => {
              try {
                const reply = await ctx.remote.tobkiriSharedImport.policy(target.workspaceId);
                if (live) setMode(reply.ok ? reply.value : 'blocked');
              } catch { if (live) setMode('blocked'); }
            };
            void ready();
            return () => { live = false; };
          }, [target.workspaceId]);
          React.useLayoutEffect(() => {
            const node = dialog.current;
            node.showModal();
            return () => { generation.current++; node.close(); };
          }, []);
          async function select(file) {
            if (submitted.current) return;
            const version = ++generation.current;
            setChecked(false);
            setState({});
            if (!file) return;
            try {
              check(file.size <= maxFile && file.size > 0, '上限は 256 KiB です。空の資料は選べません。');
              const data = await file.arrayBuffer();
              const hash = await crypto.subtle.digest('SHA-256', data);
              const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
              const next = prepare(new TextDecoder('utf-8', { fatal: true }).decode(data), digest);
              if (generation.current === version) setState({ plan: next });
            } catch (failure) {
              if (generation.current === version) setState({ error: failure instanceof TypeError
                ? 'UTF-8 の共有ファイルを選んでください。' : failure.message });
            }
          }
          async function submit() {
            if (!active || !mode || mode === 'blocked' || !checked || !plan || submitted.current
              || !workspaces.getSnapshot().items.some(matches)) return;
            submitted.current = true;
            const version = ++generation.current;
            setState({ busy: true });
            let outcome;
            try {
              const reply = await ctx.remote.tobkiriSharedImport.copy(
                target.workspaceId, plan, 'create-new-copy', crypto.randomUUID(), mode);
              if (reply.ok) outcome = reply.value;
            } catch { /* Uncertain commit: no automatic retry. */ }
            await ctx.sessions.refresh().catch(() => {});
            if (version === generation.current) setState({ outcome: outcome || { status: 'unconfirmed' } });
          }
          async function openCopy() {
            // The first refresh may have joined an older in-flight listing.
            // Never navigate to an unknown identity, or open after dismissal.
            const version = ++generation.current;
            try {
              await ctx.sessions.refresh();
              if (generation.current !== version) return;
              const id = outcome.sessionId;
              if (!ctx.sessions.list.getSnapshot().ids.includes(id) ||
                !workspaces.getSnapshot().items.some(row => matches(row) && row.sessionIds.includes(id))) {
                setOpenFailed(true);
                return;
              }
              ctx.uiWorkspace.openSession(id);
              close();
            } catch { if (generation.current === version) setOpenFailed(true); }
          }
          const status = outcome?.status === 'saved' ? '新しい会話に保存しました。続きは自分でモデルを選び、入力して送信してください。'
            : outcome?.status === 'detached' ? '保存後に所属を確認できませんでした。未分類の会話を確認してください。'
            : '保存を確認できません。再度取り込む前に一覧をご確認ください。';
          return h('dialog', { ref: dialog, className: 'tk-import', 'aria-label': label,
            onCancel: event => { event.preventDefault(); if (!busy) close(); } },
            h('style', null, css),
            h('h2', null, label),
            h('p', null, '取り込み先: ', h('strong', null, target.title), ' / ', target.path),
            mode && mode !== 'blocked' && h('p', null, '受信側の通常設定: ',
              mode === 'read-only' ? '読み取り専用' : 'ワークスペース内の書き込み', '（承認は確認）'),
            openFailed && h('p', { role: 'alert' }, '保存済みです。一覧への反映を待ってからもう一度開いてください。'),
            outcome ? h('p', { role: 'status' }, status, outcome.sessionId && ' ID: ' + outcome.sessionId)
              : busy ? h('p', { role: 'status' }, '新しいコピーを作成中…')
              : !active ? h('p', { role: 'alert' }, '取り込み先が変更されました。閉じて選び直してください。')
              : !mode ? h('p', { role: 'status' }, '受信側の通常設定を確認中…')
              : mode === 'blocked' ? h('p', { role: 'alert' },
                '受信側の通常設定と同じ安全な権限を確認できないため、取り込めません。設定は変更しません。')
              : h(React.Fragment, null,
                h('label', null, 'ローカルの共有 JSON（Tobkiri v2・添付除外版・256 KiB まで）',
                  h('input', { type: 'file', accept: '.json,application/json',
                    onChange: event => select(event.target.files?.[0]) })),
                error && h('p', { role: 'alert' }, error),
                plan && h(Preview, { plan }),
                plan && h('label', null,
                  h('input', { type: 'checkbox', checked, onChange: event => setChecked(event.target.checked) }),
                  plan.texts.length + ' 件を「' + target.title + '」に新規コピーし、既存の会話は変更しません。')),
            h('footer', null,
              h('button', { type: 'button', disabled: busy, onClick: close }, outcome ? '閉じる' : 'キャンセル'),
              outcome?.status === 'saved' && active && h('button', { type: 'button', onClick: openCopy }, 'コピーを開く'),
              !outcome && h('button', { type: 'button', disabled: !active || !plan || !checked || busy,
                onClick: submit }, '新しい会話として取り込む')));
        }
        function Overlay() {
          const [target, setTarget] = React.useState(null);
          React.useLayoutEffect(() => { show = setTarget; return () => { show = undefined; }; }, []);
          return target && h(ImportDialog, { target, close: () => setTarget(null), key: target.workspaceId });
        }
        ctx.remoteAccess.whenAccess(namespace + '/copy', function* () {
          const name = 'shell.overlay';
          yield ctx.slots.inject(name, () => ctx.slots.register({ name, id: 'tobkiri-shared-import' }, Overlay));
          yield ctx.contextMenus.register({
            id: 'tobkiri.shared-import.workspace', target: 'workspace', order: 185,
            observe: () => [workspaces],
            resolve: ({ workspaceId }) => {
              const row = workspaces.getSnapshot().items.find(item => item.workspaceId === workspaceId);
              return row ? [{ id: 'copySharedConversation', label: label + '…',
                run: () => show?.({ workspaceId, path: row.path, title: row.title }) }] : [];
            },
          });
        });
        ctx.on('connection/reset', () => show?.(null));
      }
      return { inject: ['remote'], async apply(ctx) {
        if (!ctx.remote.$host.isLoopback) return;
        await ctx.remote.$mount(wire);
        ctx.inject(['remote', 'remote.tobkiriSharedImport', 'remoteAccess', 'workspaces', 'sessions', 'slots', 'contextMenus', 'uiWorkspace'], install);
      } };
    },
  });
})();
