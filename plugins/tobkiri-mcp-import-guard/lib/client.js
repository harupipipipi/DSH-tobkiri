// A separate opt-in action. No background scan or access to DSH's import store.
window.__ModuleLoader__.load({
  id: 'tobkiri-mcp-import-guard',
  factory(require) {
    const { createElement: h, useEffect, useRef, useState } = require('react');
    const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
    const invalid = 'MCP 専用の JSON を確認してください（64 KiB、32 件まで。重複キー不可）。';
    const issue = {
      command: 'コマンド・引数・作業場所は扱えません',
      auth: '認証や環境設定は移せません',
      shape: '未対応の形式または追加項目があります',
      url: '許可した形式のループバック URL ではありません',
      duplicate: '同じ接続先がすでに候補にあります',
    };

    function endpoint({ family, port }) {
      return 'http://' + (family === 4 ? '127.0.0.1' : '[::1]') + ':' + port + '/mcp';
    }

    function classify(entry, seen) {
      if (!record(entry)) return { skip: 'shape' };
      const keys = Object.keys(entry);
      if (entry.type === 'stdio' || keys.some(k => ['command', 'args', 'cwd'].includes(k))) return { skip: 'command' };
      if (keys.some(k => ['env', 'headers', 'oauth', 'token', 'bearerToken'].includes(k))) return { skip: 'auth' };
      if (keys.length !== 2 || !['http', 'streamable-http'].includes(entry.type) ||
          typeof entry.url !== 'string') return { skip: 'shape' };
      // Never normalize an untrusted URL into an allowed one: no userinfo,
      // aliases, encoded paths, query, fragment, whitespace or port padding.
      const match = /^http:\/\/(127\.0\.0\.1|\[::1\]):([1-9][0-9]{3,4})\/mcp$/.exec(entry.url);
      if (!match) return { skip: 'url' };
      const target = { family: match[1] === '127.0.0.1' ? 4 : 6, port: Number(match[2]) };
      if (target.port < 1024 || target.port > 65535 || endpoint(target) !== entry.url) return { skip: 'url' };
      if (seen.has(endpoint(target))) return { skip: 'duplicate' };
      seen.add(endpoint(target));
      return { target };
    }

    // Each JSON object member contributes exactly one colon outside strings.
    // JSON.parse collapses duplicate (even escape-equivalent) names; compare
    // raw vs surviving member counts before considering a candidate.
    async function review(file) {
      if (file.size > 65536) return;
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
        let balance = 0, quoted = false;
        for (let i = 0; i < text.length; i++) {
          if (quoted && text[i] === '\\') i++;
          else if (text[i] === '"') quoted = !quoted;
          else if (!quoted && text[i] === ':') balance++;
        }
        const data = JSON.parse(text, (_, v) => {
          if (record(v)) balance -= Object.keys(v).length;
          return v;
        });
        if (balance || !record(data) || Object.keys(data).length !== 1 || !record(data.mcpServers)) return;
        const entries = Object.values(data.mcpServers);
        if (!entries.length || entries.length > 32) return;
        const seen = new Set();
        return entries.map(entry => classify(entry, seen));
      } catch { /* Decoder and parser errors may contain pieces of the source. */ }
    }

    const css = '.tmcg button,.tmcg-open{font:inherit;color:inherit;border:1px solid var(--dsw-alias-border-l1,#8886);'
      + 'background:transparent;border-radius:8px;padding:6px 10px;cursor:pointer;white-space:normal}'
      + '.tmcg button:disabled{opacity:.52;cursor:default}.tmcg button:not(:disabled):hover,.tmcg-open:hover{background:#8495aa26}'
      + '.tmcg{margin:auto;width:min(530px,93vw);max-height:88dvh;overflow:auto;padding:20px;box-sizing:border-box;'
      + 'border:1px solid var(--dsw-alias-border-l1,#8886);border-radius:18px;box-shadow:0 18px 70px #0003;'
      + 'color:var(--dsw-alias-label-primary,CanvasText);background:var(--dsw-alias-bg-layer-2,Canvas);'
      + 'font:14px/1.6 system-ui;white-space:normal;overflow-wrap:anywhere;text-align:left}'
      + '.tmcg::backdrop{background:#10182066}.tmcg h2{font-size:19px;margin:0}.tmcg p{margin:9px 0}'
      + '.tmcg ol{padding-left:24px}.tmcg li{padding:5px}.tmcg label{display:flex;gap:8px;cursor:pointer;align-items:flex-start}'
      + '.tmcg input[type=checkbox]{appearance:auto;flex:none;width:16px;height:16px;margin-top:3px}'
      + '.tmcg footer{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;margin-top:14px}'
      + '.tmcg .tmcg-save:not(:disabled){background:#165bc2;color:white}.tmcg .tmcg-allow{background:#8495aa19;border-radius:9px;padding:10px}';

    function Action({ read }) {
      const sheet = useRef(null), input = useRef(null), serial = useRef(0), busy = useRef(false);
      const [rows, setRows] = useState([]);
      const [approved, allow] = useState(false);
      const [phase, go] = useState('choose');
      const [names, setNames] = useState([]);
      const chosen = rows.filter(row => row.checked);
      const finished = phase === 'done' || phase === 'unknown' || phase === 'refused';
      useEffect(() => () => { serial.current++; }, []);

      function reset() {
        serial.current++;
        setRows([]);
        setNames([]);
        allow(false);
        go('choose');
      }
      async function load(event) {
        const file = event.target.files[0];
        event.target.value = '';
        if (!file || busy.current) return;
        reset();
        const seq = serial.current;
        go('loading');
        const result = await read(file);
        if (seq !== serial.current || !sheet.current?.open) return;
        setRows(result ?? []);
        go(result ? 'review' : 'invalid');
      }
      async function save() {
        if (busy.current || phase !== 'review' || !approved || !chosen.length) return;
        busy.current = true;
        go('saving');
        try {
          const result = await fetch('/tobkiri/mcp-import-guard', {
            method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
            headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15000),
            body: JSON.stringify({ approval: 'add-disabled-loopback-v1', targets: chosen.map(row => row.target) }),
          });
          if (result.status === 409) return go('refused');
          if (!result.ok) return go('unknown');
          const { names: ids } = await result.json();
          if (!Array.isArray(ids) || ids.length !== chosen.length ||
              !ids.every(id => typeof id === 'string' && /^mcp_[0-9a-f]{28}$/.test(id))) return go('unknown');
          setNames(ids);
          go('done');
        } catch { go('unknown'); }
        finally { busy.current = false; }
      }

      return h('div', null, h('style', null, css),
        h('button', { className: 'tmcg-open', type: 'button', onClick: () => {
          reset();
          sheet.current.showModal();
        } }, 'ローカル取込'),
        h('dialog', { ref: sheet, className: 'tmcg', 'aria-label': 'ローカル MCP の取込',
          onCancel: e => { if (busy.current) e.preventDefault(); }, onClose: reset },
          h('h2', null, 'ローカル MCP の取込'),
          !finished && h('div', null,
            h('p', null, 'mcpServers だけの JSON をこの端末で確認します。HTTP の 127.0.0.1 または [::1]、ポート 1024〜65535、パス /mcp 限定です。'),
            h('input', { type: 'file', accept: '.json,application/json', hidden: true, ref: input, onChange: load }),
            h('button', { type: 'button', disabled: phase === 'saving', onClick: () => input.current.click() }, 'JSON を選ぶ'),
            phase === 'invalid' && h('p', { role: 'alert' }, invalid),
            rows.length > 0 && h('div', null,
              h('p', null, '保存する接続先を選択してください。名前は保存時に自動生成します。'),
              h('ol', null, rows.map(({ target, skip, checked }, i) => h('li', { key: i },
                skip ? '除外：' + issue[skip] : h('label', null,
                  h('input', { type: 'checkbox', checked: !!checked, disabled: phase === 'saving', onChange: () => {
                    allow(false);
                    setRows(rows.map((r, j) => i === j ? { target, checked: !checked } : r));
                  } }), endpoint(target))))),
              h('p', null, '除外項目は保存されません。認証などは標準の「MCP サーバーを追加」で個別に設定してください。'),
              h('label', { className: 'tmcg-allow' },
                h('input', { type: 'checkbox', checked: approved, disabled: !chosen.length || phase === 'saving',
                  onChange: e => allow(e.target.checked) }),
                '選択した ' + chosen.length + ' 件を Web プロファイルの mcp-manager 設定に追加することを許可します。接続も実行もしません。'))),
          h('div', { role: 'status' },
            phase === 'loading' && '確認中…', phase === 'saving' && '保存中…',
            phase === 'done' && h('div', null,
              h('p', null, '無効のまま保存しました。保存先は Web の cordis.patch.yml（mcp-manager → config → servers）です。標準のカスタムサーバー一覧とは別です。'),
              h('ol', null, names.map((name, i) => h('li', { key: name }, endpoint(chosen[i].target), ' → ', h('code', null, name))))),
            phase === 'refused' && 'この構成では保存できません。共有設定や追加パッチを使わないローカル Web プロファイルが必要です。',
            phase === 'unknown' && '保存結果を確認できません。再試行する前にWeb の cordis.patch.yml で mcp-manager を確認してください。'),
          h('footer', null,
            h('button', { type: 'button', disabled: phase === 'saving', onClick: () => sheet.current.close() }, finished ? '閉じる' : 'キャンセル'),
            !finished && h('button', { type: 'button', className: 'tmcg-save',
              disabled: !approved || !chosen.length || phase !== 'review', onClick: save }, '無効のまま保存'))));
    }

    function apply(ctx) {
      if (!['127.0.0.1', '[::1]', 'localhost'].includes(location.hostname)) return;
      ctx.inject(['slots', 'remote.connectors', 'remote.mcpManager'], scope => {
        scope.slots.inject('connectors.actions', () => scope.slots.register({
          name: 'connectors.actions', id: 'tobkiri-mcp-import-guard', order: -2,
          inject: () => ({ read: review }),
        }, Action));
      });
    }
    return { inject: [], apply };
  },
});
