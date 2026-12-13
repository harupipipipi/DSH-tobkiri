(() => {
  'use strict';
  const pkg = 'dsh-tobkiri-ui-isolation-check';
  const kind = 'tobkiri-ui-isolation-check';
  const title = 'UI 分離の動作確認';
  const label = '同梱の表示サンプル';
  const local = origin => /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(origin);
  const policy = "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; fullscreen 'none'; display-capture 'none'; payment 'none'";
  const csp = "default-src 'none'; script-src 'sha256-+7wRZPqeCcec8iGSSuTD1UMpQygmJLDM0mKcxSVzd/Y='; style-src 'sha256-Zo1WfAEQ2RLZpJzn1Iuy/gRgd95D+O7j93pwgiWGcTM='; connect-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'; frame-src 'none'";

  // These two immutable strings are pinned in the CSP. They are never built
  // from a plugin, URL, user HTML or a Host response.
  const style = [
    'body{font:14px/1.55 system-ui;margin:14px;color:#183a49;background:#edf7fa}',
    'h3{font-size:15px;margin:0 0 6px}p{margin:6px 0}',
    'button{font:inherit;color:white;background:#135d74;border:0;padding:5px 10px;border-radius:6px}',
    'button:focus-visible{outline:3px solid #8a4200;outline-offset:3px}button:disabled{background:#52636b}',
  ].join('');
  const script = [
    "(() => {",
    "  'use strict';",
    "  const { mount, receiver } = document.currentScript.dataset;",
    "  const { port1: port, port2 } = new MessageChannel();",
    "  const note = document.querySelector('p'), button = document.querySelector('button');",
    "  const packet = type => ({ v: 1, mount, type });",
    "  port.onmessage = event => {",
    "    const d = event.data;",
    "    if (!d || d.v !== 1 || d.mount !== mount || Object.keys(d).length !== 3) return;",
    "    if (d.type !== 'view' && d.type !== 'expandOnce') return;",
    "    port.onmessage = null;",
    "    note.textContent = d.type === 'view' ? '表示のみ。操作はできません。' : 'この枠の高さを1回だけ変更できます。';",
    "    if (d.type === 'expandOnce') {",
    "      button.disabled = false;",
    "      button.addEventListener('click', () => {",
    "        button.disabled = true;",
    "        port.postMessage(packet('expand'));",
    "      }, { once: true });",
    "    }",
    "    port.postMessage(packet('ready'));",
    "  };",
    "  addEventListener('pagehide', () => port.close(), { once: true });",
    "  parent.postMessage(packet('hello'), receiver, [port2]);",
    "})();",
  ].join('\n');
  function sample(receiver, mount) {
    if (!local(receiver) || !/^[0-9a-f]{32}$/.test(mount)) throw Error('Unsupported context');
    return '<!doctype html><html lang="ja"><head><meta charset="utf-8">' +
      '<meta http-equiv="Content-Security-Policy" content="' + csp + '">' +
      '<meta name="referrer" content="no-referrer"><title>' + label + '</title>' +
      '<style>' + style + '</style></head><body><h3>表示サンプル v1</h3>' +
      '<p>接続を待っています。</p><button disabled>枠を広げる</button>' +
      '<script data-mount="' + mount + '" data-receiver="' + receiver + '">' + script + '</script></body></html>';
  }
  const status = {
    idle: '開始前。表示枠はありません。',
    wait: '接続を確認中です。',
    ready: '同梱サンプルの表示枠に接続済み。opaque origin（null）を確認しました。',
    expanded: '枠を拡大し、1回の操作許可を使い切りました。',
    failed: '接続できません。表示枠を破棄しました。',
    expired: '期限切れ。接続を閉じ、表示枠を破棄しました。',
    stopped: '停止しました。次の確認には新しい表示枠を使います。',
    unsupported: 'この環境では利用できません。分離なしでは表示しません。',
  };
  function packet(value, mount, type) {
    return value && typeof value === 'object' && !Array.isArray(value)
      && Object.keys(value).length === 3 && value.v === 1 && value.mount === mount && value.type === type;
  }

  // One isolated browsing context and a single, short-lived port per click.
  // No window-wide listener survives the handshake. Never accept a URL,
  // a command, a caller-selected size, a session or arbitrary props.
  function launch({ host, signal, mode, seconds, show }, win = window) {
    const doc = win.document;
    if (!local(win.location.origin) || win.isSecureContext !== true || !win.MessageChannel ||
        !win.crypto?.getRandomValues || signal.aborted || doc.hidden ||
        !['view', 'expandOnce'].includes(mode) || ![10, 45].includes(seconds)) {
      show('unsupported');
      return;
    }
    const frame = doc.createElement('iframe');
    if (!('sandbox' in frame && 'srcdoc' in frame && 'allow' in frame)) {
      show('unsupported');
      return;
    }
    const mount = Array.from(win.crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join('');
    const start = win.performance.now(), wall = Date.now();
    const elapsed = () => Math.max(win.performance.now() - start, Date.now() - wall);
    let state = 'wait', port, timer;
    function end(reason = 'stopped') {
      if (state === 'closed') return;
      state = 'closed';
      win.clearTimeout(timer);
      win.removeEventListener('message', hello);
      win.removeEventListener('pagehide', stop);
      doc.removeEventListener('visibilitychange', hidden);
      signal.removeEventListener('abort', stop);
      if (port) {
        port.onmessage = port.onmessageerror = null;
        port.close();
      }
      frame.remove();
      show(reason);
    }
    function stop() { end(); }
    function hidden() { if (doc.hidden) end(); }
    function failed() { end('failed'); }
    function current() {
      if (state === 'closed') return false;
      if (signal.aborted || doc.hidden || !frame.isConnected) end();
      else if (elapsed() >= seconds * 1000) end('expired');
      else if (state === 'wait' && elapsed() >= 3000) failed();
      return state !== 'closed';
    }
    function receive(event) {
      if (!current()) return;
      if (event.ports.length) return failed();
      if (state === 'wait' && packet(event.data, mount, 'ready')) {
        win.clearTimeout(timer);
        timer = win.setTimeout(() => end('expired'), seconds * 1000 - elapsed());
        state = 'ready';
        show(state);
      } else if (state === 'ready' && mode === 'expandOnce' && packet(event.data, mount, 'expand')) {
        state = 'expanded';
        frame.height = '224';
        show(state);
      } else failed();
    }
    function hello(event) {
      if (event.source !== frame.contentWindow || !current()) return;
      win.removeEventListener('message', hello);
      if (event.origin !== 'null' || event.ports.length !== 1 || !packet(event.data, mount, 'hello')) {
        for (const p of event.ports) p.close();
        return failed();
      }
      try {
        port = event.ports[0];
        port.onmessage = receive;
        port.onmessageerror = failed;
        port.postMessage({ v: 1, mount, type: mode });
      } catch { failed(); }
    }
    try {
      frame.title = label;
      frame.height = '168';
      frame.referrerPolicy = 'no-referrer';
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.allow = policy;
      frame.srcdoc = sample(win.location.origin, mount);
      win.addEventListener('message', hello);
      win.addEventListener('pagehide', stop);
      doc.addEventListener('visibilitychange', hidden);
      signal.addEventListener('abort', stop, { once: true });
      timer = win.setTimeout(failed, 3000);
      show(state);
      host.append(frame);
    } catch { failed(); }
    if (state !== 'closed') return stop;
  }

  if (typeof window === 'undefined') {
    module.exports = { sample, launch };
    return;
  }
  window.__ModuleLoader__.load({
    id: pkg,
    factory(require) {
      const React = require('react'), h = React.createElement;
      const css = [
        '.tk-iso{box-sizing:border-box;height:100%;overflow:auto;overflow-wrap:anywhere;padding:16px;font:14px/1.6 system-ui}',
        '.tk-iso h2{font-size:17px;font-weight:650}.tk-iso p{margin:10px 0}',
        '.tk-iso details{border-block:1px solid #82939b66;padding:8px 0;margin:12px 0}',
        '.tk-iso summary,.tk-iso button{cursor:pointer}.tk-iso label{display:block;margin:12px 0}',
        '.tk-iso select,.tk-iso button{display:block;max-width:100%;padding:7px 9px;border-radius:7px;font:inherit}',
        '.tk-iso select{border:1px solid #82939b88;color:inherit;background:inherit;width:100%}',
        '.tk-iso button{color:white;background:#16586e;font-weight:600}',
        '.tk-iso :focus-visible{outline:2px solid currentColor;outline-offset:3px}',
        '.tk-iso button:focus-visible{outline-color:#389dbe}',
        '.tk-iso iframe{box-sizing:border-box;width:100%;border:1px solid #73939f;border-radius:10px}',
        '.tk-iso [role=status]{border-inline-start:3px solid #389dbe;padding-inline-start:10px}',
      ].join('');
      function install(ctx) {
        const generations = ctx.connection.generation;
        const currentId = () => generations.getSnapshot()?.id;
        const stops = new Set();
        ctx.on('connection/reset', () => { for (const stop of stops) stop(); });
        function Page({ signal, generationId }) {
          const [mode, setMode] = React.useState('view');
          const [seconds, setSeconds] = React.useState(45);
          const [phase, setPhase] = React.useState('idle');
          const [result, setResult] = React.useState(null);
          const host = React.useRef(null), control = React.useRef(null), running = React.useRef(null);
          const active = ['wait', 'ready', 'expanded'].includes(phase);
          React.useLayoutEffect(() => {
            const stop = () => running.current?.();
            stops.add(stop);
            return () => { stops.delete(stop); stop(); };
          }, [signal]);
          function toggle() {
            if (running.current) return running.current();
            if (generationId !== currentId()) return;
            // Only the last measurement, while this pane remains visible.
            // Do not retain the port, frame, mount token or session in the result.
            const started = performance.now();
            let observed = false, expanded = false;
            setResult(null);
            function show(next) {
              if (next === 'ready') observed = true;
              if (next === 'expanded') expanded = true;
              if (!['wait', 'ready', 'expanded'].includes(next)) {
                running.current = null;
                if (next !== 'unsupported') setResult({ observed, expanded, mode, seconds,
                  elapsed: ((performance.now() - started) / 1000).toFixed(1) });
                setMode('view');
                if (document.activeElement === document.body) control.current?.focus();
              }
              setPhase(next);
            }
            try { running.current = launch({ host: host.current, signal, mode, seconds, show }); }
            catch { show('failed'); }
          }
          return h('section', { className: 'tk-iso', 'aria-label': title },
            h('style', null, css),
            h('h2', null, title),
            h('p', null, 'このブラウザーで同梱サンプル v1 の接続と停止を確認します。外部の拡張や会話の内容は読み込みません。'),
            h('details', null, h('summary', null, '表示枠の制限'),
              h('p', null, '毎回、新しい sandbox で同梱の描画器だけを使います。接続先はこの画面の専用ポートだけです。'),
              h('p', null, '外部接続は CSP で禁止。ファイル・モデル・Host 操作は提供しません。接続の待ち時間は3秒までです。'),
              h('p', null, '拡大を許可しても、この枠の高さを168pxから224pxに変更する1回だけです。')),
            h('label', null, '今回の操作',
              h('select', { value: mode, disabled: active, onChange: e => setMode(e.target.value) },
                h('option', { value: 'view' }, '表示のみ'),
                h('option', { value: 'expandOnce' }, '枠の拡大を1回許可'))),
            h('label', null, '開始から自動停止まで',
              h('select', { value: seconds, disabled: active, onChange: e => setSeconds(Number(e.target.value)) },
                h('option', { value: 45 }, '45秒'), h('option', { value: 10 }, '10秒'))),
            h('button', { type: 'button', ref: control, onClick: toggle }, active ? '停止して破棄' : '新しい枠で確認'),
            h('p', { role: 'status' }, status[phase], phase === 'ready' &&
              (mode === 'view' ? '表示のみ。拡大は許可していません。' : '拡大は1回だけ許可。拡大の動作は未確認です。')),
            h('div', { ref: host }),
            result && h('p', null, '直前の確認：', result.mode === 'view' ? '表示のみ' : '拡大を1回許可',
              ' / 期限 ', result.seconds, '秒 / 経過 ', result.elapsed, '秒', h('br'),
              result.observed ? 'opaque origin（null）を確認' : '接続は未確認',
              ' / 拡大 ', result.expanded ? '1回' : '0回', ' / 表示枠は破棄済み',
              result.mode === 'expandOnce' && !result.expanded && '（拡大の動作は未確認）'),
            h('p', null, 'この確認は、第三者のコードの隔離や Host の保護を保証しません。'));
        }
        function Tab({ sessionId, useTabInfo }) {
          const { tab } = useTabInfo();
          // reset announces an established connection, not its loss. Unmount
          // on loss and never reuse a previous generation's result or mode.
          const id = React.useSyncExternalStore(generations.subscribe, currentId);
          if (!tab.visible || tab.signal.aborted) return null;
          if (id === undefined) return h('section', { className: 'tk-iso', 'aria-label': title },
            h('style', null, css), h('h2', null, title),
            h('p', { role: 'status' }, 'Host との接続を確認できないため、診断は利用できません。再接続後に改めて開始してください。'));
          return h(Page, { key: JSON.stringify([sessionId, tab.id, id]), signal: tab.signal, generationId: id });
        }
        const slot = 'sidebar.right.pane.tab';
        ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key: pkg }, Tab));
        ctx.sidebarRightTabs.register({ id: pkg, kind, title: () => title, guide: [
          { id: 'open', order: 172, title: () => title, description: () => '同梱見本の接続・期限・停止を確認' },
        ] });
      }
      return { inject: ['remote', 'connection'], apply(ctx) {
        if (ctx.remote.$host.isLoopback && local(location.origin)) ctx.inject(['slots', 'sidebarRightTabs'], install);
      } };
    },
  });
})();
