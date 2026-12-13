// Shared by the local Web self-test and the Node receipt-only API. No socket,
// credential lookup, bot registration, history access or downstream dispatch.
(() => {
  function createLineReceiver(policy, verifier) {
    const { destination, kind, id } = policy ?? {};
    const user = value => typeof value === 'string' && /^U[0-9a-f]{32}$/.test(value);
    if (!user(destination) || typeof id !== 'string' ||
        !((kind === 'group' && /^C[0-9a-f]{32}$/.test(id)) || (kind === 'room' && /^R[0-9a-f]{32}$/.test(id))) ||
        !(verifier instanceof CryptoKey) || verifier.type !== 'secret' || verifier.extractable ||
        verifier.algorithm.name !== 'HMAC' || verifier.algorithm.hash.name !== 'SHA-256' ||
        verifier.usages.length !== 1 || verifier.usages[0] !== 'verify') throw new TypeError('Invalid receipt binding');
    const byEvent = new Map(), byMessage = new Map();
    const opened = Date.now(), encoder = new TextEncoder();
    let lastTime = opened, chain = Promise.resolve(), pending = 0;
    const status = code => Object.freeze({ code });
    const single = code => [status(code)];
    function close() {
      verifier = undefined;
      byEvent.clear();
      byMessage.clear();
    }
    async function hash(parts) {
      const copy = encoder.encode(JSON.stringify(parts));
      try { return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', copy)))); }
      finally { copy.fill(0); }
    }
    function mentioned(message) {
      const list = message.mention?.mentionees;
      if (!Array.isArray(list) || list.length !== 1) return false;
      const m = list[0];
      // Narrow subset: a single leading self-mention and a non-empty text.
      return m?.type === 'user' && m.isSelf === true && (m.userId === undefined || m.userId === destination) &&
        m.index === 0 && Number.isSafeInteger(m.length) && m.length > 1 && m.length < message.text.length &&
        message.text.startsWith('@') && message.text.slice(m.length).trim() !== '';
    }
    async function inspect(event) {
      if (event?.type !== 'message' || event.message?.type !== 'text') return status('unsupported');
      if (event.mode !== 'active') return status('inactive');
      const source = event.source;
      if (source?.type !== kind || (kind === 'group'
        ? source.groupId !== id || 'roomId' in source
        : source.roomId !== id || 'groupId' in source)) return status('foreign');
      if (!user(source.userId) || source.userId === destination) return status('sender');
      const eventId = event.webhookEventId, message = event.message, at = event.timestamp;
      const repeated = event.deliveryContext?.isRedelivery;
      if (!Number.isSafeInteger(at) || at < 1 || typeof repeated !== 'boolean' ||
          typeof eventId !== 'string' || !/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(eventId) ||
          typeof message.id !== 'string' || !/^[0-9]{1,32}$/.test(message.id) ||
          typeof message.text !== 'string' || message.text.length > 2048 || !message.text.isWellFormed())
        return status('invalid');
      if (!mentioned(message)) return status('unaddressed');
      // Only these identity fields define the receipt version. Transport
      // metadata, including the changing redelivery flag, is not a new input.
      const [eventKey, messageKey, version] = await Promise.all([
        hash(['event', eventId]), hash(['message', message.id]),
        hash([1, destination, kind, id, eventId, at, source.userId, message.id, message.text,
          message.mention.mentionees[0].length]),
      ]);
      return { eventKey, messageKey, version, at, repeated };
    }
    function register(item, now) {
      if (item.code) return item;
      if (item.at <= opened || item.at > now || now - item.at >= 120000) return status('expired');
      const old = byEvent.get(item.eventKey) ?? byMessage.get(item.messageKey);
      if (old) return old.version === item.version
        ? Object.freeze({ code: 'duplicate', revision: old.revision }) : status('changed');
      if (item.repeated) return status('unseen-redelivery');
      if (byEvent.size >= 128) return status('full');
      const saved = { version: item.version, revision: byEvent.size + 1 };
      byEvent.set(item.eventKey, saved);
      byMessage.set(item.messageKey, saved);
      return Object.freeze({ code: 'received', revision: saved.revision });
    }
    async function check(raw, signature) {
      if (!verifier) return single('closed');
      if (typeof signature !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(signature)) return single('signature');
      const expected = atob(signature);
      if (btoa(expected) !== signature || !await crypto.subtle.verify('HMAC', verifier,
        Uint8Array.from(expected, c => c.charCodeAt(0)), raw)) return single('signature');
      if (!verifier) return single('closed');
      // This is intentionally the first decode or parse of the signed bytes.
      let envelope;
      try { envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)); }
      catch { return single('invalid'); }
      if (envelope?.destination !== destination) return single('wrong-bot');
      const events = envelope.events;
      if (!Array.isArray(events) || events.length > 10) return single('invalid');
      if (!events.length) return single('probe');
      // All asynchronous work precedes the synchronous per-receiver commit.
      const items = await Promise.all(events.map(inspect));
      const now = Date.now();
      if (now < lastTime) close();
      lastTime = now;
      if (!verifier) return single('closed');
      return items.map(item => register(item, now));
    }
    function receive(bytes, signature) {
      if (!verifier) return Promise.resolve(single('closed'));
      if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 65536) return Promise.resolve(single('invalid'));
      if (pending >= 8) return Promise.resolve(single('busy'));
      const raw = new Uint8Array(bytes); // Also copies a Buffer; no borrowed view across the await.
      pending++;
      const run = chain.then(() => check(raw, signature)).catch(() => single('temporary'))
        .finally(() => { raw.fill(0); pending--; });
      chain = run.then(() => undefined);
      return run;
    }
    return Object.freeze({ receive, close });
  }

  if (typeof window === 'undefined') {
    module.exports = { createLineReceiver };
    return;
  }

  // Entirely synthetic. No paste, file, URL, real ID or key entry points.
  function panel(bind) {
    const by = id => document.getElementById(id);
    const kind = by('kind'), start = by('start'), stop = by('stop'), cases = by('cases');
    const log = by('log'), info = by('status'), count = by('count');
    const names = new Map(Object.entries({
      received: '受領（試験のみ）', duplicate: '再送を除外', changed: '同じ識別子で内容が変化',
      'unseen-redelivery': '元の受領がない再送', signature: '署名不一致', foreign: '許可していない宛先',
      'wrong-bot': '別のボット', unaddressed: 'ボット宛てではない', sender: '送信者を確認できない',
      expired: '受領時刻が対象外', inactive: '非アクティブ', invalid: '形式が不正', probe: '疎通確認のみ',
      unsupported: '非対応のイベント', closed: '停止済み', busy: '処理中の上限', full: '受領記録の上限',
      temporary: '一時エラー（受領なし）',
    }));
    const destination = 'U' + '0'.repeat(32);
    let receiver, signer, prior, issued, accepted, generation = 0;
    function reset() {
      generation++;
      receiver?.close();
      receiver = signer = prior = undefined;
      issued = accepted = 0;
      count.textContent = '0';
      log.replaceChildren();
      kind.value = '';
      kind.disabled = false;
      start.disabled = cases.disabled = true;
      stop.hidden = true;
      info.textContent = '停止中';
    }
    kind.onchange = () => { start.disabled = !kind.value; };
    start.onclick = async () => {
      if (receiver || kind.disabled || !kind.value) return;
      const current = ++generation;
      kind.disabled = start.disabled = true;
      stop.hidden = false;
      try {
        const raw = crypto.getRandomValues(new Uint8Array(32));
        const key = use => crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, [use]);
        const [verify, sign] = await Promise.all([key('verify'), key('sign')]).finally(() => raw.fill(0));
        if (current !== generation) return;
        const id = (kind.value === 'group' ? 'C' : 'R') + '1'.repeat(32);
        receiver = bind({ destination, kind: kind.value, id }, verify);
        signer = sign;
        info.textContent = '試験中 ・ ' + kind.selectedOptions[0].textContent + ' に固定';
        cases.disabled = false;
      } catch {
        if (current !== generation) return;
        reset();
        info.textContent = '署名を検証できないため試験を開始できません。';
      }
    };
    function example(mode) {
      const repeat = mode === 'repeat' || mode === 'changed';
      const ticket = repeat && prior ? prior : { n: ++issued, time: Date.now() };
      const source = { type: kind.value, userId: 'U' + '2'.repeat(32) };
      source[kind.value === 'group' ? 'groupId' : 'roomId'] =
        (kind.value === 'group' ? 'C' : 'R') + (mode === 'foreign' ? '3' : '1').repeat(32);
      const mention = { mentionees: [{ type: 'user', index: 0, length: 7, isSelf: mode !== 'other' }] };
      const event = {
        type: 'message', mode: 'active', source, webhookEventId: String(ticket.n).padStart(26, '0'),
        timestamp: ticket.time - (mode === 'old' ? 130000 : 0), deliveryContext: { isRedelivery: repeat },
        message: { id: String(ticket.n), type: 'text', text: mode === 'changed' ? '@sample B' : '@sample A', mention },
      };
      return { ticket, bytes: new TextEncoder().encode(JSON.stringify({ destination, events: [event] })) };
    }
    async function simulate(mode) {
      if (!receiver || cases.disabled) return;
      const current = generation;
      cases.disabled = true;
      let result;
      try {
        const { ticket, bytes } = example(mode);
        const signature = await crypto.subtle.sign('HMAC', signer, bytes);
        if (current !== generation) return;
        const header = btoa(String.fromCharCode(...new Uint8Array(signature)));
        [result] = await receiver.receive(bytes, mode === 'unsigned' ? '' : header);
        if (current !== generation) return;
        if (result.code === 'received') { prior = ticket; count.textContent = String(++accepted); }
      } catch { result = { code: 'temporary' }; }
      if (current !== generation) return;
      const row = document.createElement('li');
      row.textContent = (names.get(result.code) || names.get('temporary')) +
        (result.revision ? ' ・ 受領版 ' + result.revision : '');
      log.prepend(row);
      if (log.children.length > 6) log.lastElementChild.remove();
      cases.disabled = result.code === 'closed';
      if (cases.disabled) info.textContent = '停止済み ・ 表示は試験履歴です。再開するには「停止して消去」を選んでください。';
    }
    for (const button of cases.querySelectorAll('button')) button.onclick = () => simulate(button.value);
    stop.onclick = reset;
    window.addEventListener('pagehide', reset);
    reset();
  }

  function frame() {
    const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
    const source = '(' + panel.toString() + ')(' + createLineReceiver.toString() + ');';
    return [
      '<!doctype html><html lang="ja"><head><meta charset="utf-8">',
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; base-uri \'none\'; form-action \'none\';' +
      ' style-src \'nonce-' + nonce + '\'; script-src \'nonce-' + nonce + '\'">',
      '<style nonce="' + nonce + '">',
      ':root{color-scheme:light dark;--line:#8595a75c;--tone:light-dark(#09574d,#87e7d4)}',
      '*{box-sizing:border-box}body{margin:0;padding:0 18px 18px;background:Canvas;color:CanvasText;font:14px/1.55 system-ui,sans-serif}',
      '.notice{padding:12px 14px;margin:0 0 14px;background:#10a28317;border-radius:10px;color:var(--tone)}',
      '.row{display:flex;flex-wrap:wrap;align-items:center;gap:9px}select,button{padding:8px 11px;background:Canvas;',
      'border-radius:8px;border:1px solid var(--line);font:inherit;color:inherit;cursor:pointer}',
      '#start{background:#096557;color:white}button:disabled,select:disabled{opacity:.55;cursor:auto}',
      'fieldset{margin:14px 0;border:0;padding:0;min-width:0;display:grid;grid-template-columns:repeat(2,1fr);gap:7px}',
      'fieldset button{text-align:left}#status{font-weight:600;color:var(--tone);margin:10px 0}',
      'section{border-top:1px solid var(--line);padding-top:12px}ol{padding:0;margin:8px 0;list-style:none}',
      'li{font-size:13px;padding:4px 8px}li:first-child{background:#8495ab1a;font-weight:600;border-radius:6px}',
      'small{opacity:.86}h2{font-size:15px;margin:0}@media(max-width:400px){fieldset{grid-template-columns:1fr}}',
      '</style></head><body><p class="notice"><b>合成イベント専用 ・ LINE 未接続</b><br>',
      '実際のグループやルームは読み取りません。DSH の会話への登録や返信も行いません。</p>',
      '<div class="row"><label>試験先 <select id="kind"><option value="">選択してください</option>',
      '<option value="group">仮想グループ A</option><option value="room">仮想ルーム B</option></select></label>',
      '<button id="start" disabled>受領試験を開始</button><button id="stop" hidden>停止して消去</button></div>',
      '<div id="status" role="status"></div>',
      '<small>先頭でボットだけにメンションしたテキストが対象です。試験先を変えるにはいったん停止します。</small>',
      '<fieldset id="cases" aria-label="合成イベント" disabled>',
      '<button value="message">新しいメンション</button><button value="repeat">再配信</button>',
      '<button value="changed">再配信で本文が変化</button><button value="foreign">別の宛先</button>',
      '<button value="other">他の人へのメンション</button><button value="unsigned">署名なし</button>',
      '<button value="old">受領期限外</button></fieldset>',
      '<section><h2>受領 <span id="count">0</span> 件 ・ 返信なし</h2>',
      '<ol id="log" aria-live="polite"></ol><small>直近 6 件の判定です。受領版はこの試験内の連番です。',
      '試験開始より後に発生し、判定時に発生から 120 秒未満の新着だけが対象です。「停止して消去」で記録を消去します。返信期限を判定するものではありません。</small></section>',
      '<script nonce="' + nonce + '">' + source + '</script></body></html>',
    ].join('');
  }

  window.__ModuleLoader__.load({
    id: 'dsh-tobkiri-line-receipts',
    factory(require) {
      const React = require('react'), h = React.createElement;
      const title = 'LINE 受領試験';
      function Launcher({ wide }) {
        const dialog = React.useRef(null);
        const [open, setOpen] = React.useState(false);
        React.useLayoutEffect(() => {
          if (open && !dialog.current.open) dialog.current.showModal();
        }, [open]);
        return h(React.Fragment, null,
          h('button', { type: 'button', 'aria-label': title, title, onClick: () => setOpen(true),
            style: { display: 'flex', gap: 8, alignItems: 'center', padding: '8px 10px', color: 'inherit',
              font: 'inherit', cursor: 'pointer', borderRadius: 8 } },
          h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', 'aria-hidden': true, stroke: 'currentColor',
            fill: 'none', strokeWidth: 1.7, strokeLinejoin: 'round' },
          h('rect', { x: 2, y: 4, width: 20, height: 16, rx: 3 }), h('path', { d: 'M6 12l4 4 8-8' })),
          wide ? title : null),
          open && h(Modal, { dialog, close: () => setOpen(false) }));
      }
      function Modal({ dialog, close }) {
        const [source] = React.useState(frame);
        return h('dialog', { ref: dialog, 'aria-label': title, onClose: close,
          style: { padding: 0, margin: 'auto', width: 'min(650px,95vw)', height: 'min(690px,94dvh)', overflow: 'hidden',
            border: '1px solid #8998b460', color: 'CanvasText', background: 'Canvas', borderRadius: 15, colorScheme: 'light dark' } },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 18px', height: 58 } },
        h('strong', { style: { fontSize: 17 } }, title),
        h('button', { type: 'button', onClick: () => dialog.current.close(),
          style: { padding: '6px 10px', cursor: 'pointer', border: '1px solid #8998b460', borderRadius: 8 } }, '閉じて破棄')),
        h('iframe', { title: 'LINE 合成イベント', sandbox: 'allow-scripts', referrerPolicy: 'no-referrer',
          srcDoc: source, style: { width: '100%', height: 'calc(100% - 58px)', display: 'block', border: 0 } }));
      }
      function apply(ctx) {
        if (!['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname) || window !== window.top ||
            window.dshDesktop || '__TAURI_INTERNALS__' in window || '__DSH_NATIVE_PICKER__' in window ||
            !globalThis.HTMLDialogElement?.prototype.showModal) return;
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action', id: 'tobkiri.line-receipts', order: 94,
        }, Launcher));
      }
      return { inject: ['slots'], apply };
    },
  });
})();
