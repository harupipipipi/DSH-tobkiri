// The parent page owns only the button and an empty dialog. File selection,
// decoding and download all live in a sandboxed, separate-origin document.
(() => {
  function policy() {
    class RuleError extends Error {}
    const mask = '[REDACTED]';
    const formats = new Map([
      ['txt', 'text/plain'], ['log', 'text/x-log'], ['ini', 'text/x-ini'], ['conf', 'text/x-config'],
    ]);
    function metadata({ name, type, size, webkitRelativePath }) {
      if (!Number.isSafeInteger(size) || size < 1 || size > 32768)
        throw new RuleError('空ファイルまたは 32 KiB を超えるファイルは扱えません。');
      if (typeof name !== 'string' || name.length > 120 || webkitRelativePath ||
          !/^[\p{L}\p{N}_-][\p{L}\p{N}_ .()-]*\.[a-z]+$/iu.test(name) ||
          /(?:^|[._ -])(?:env|credentials?|private|secrets?|tokens?|passwd|auth|cookies?|id_rsa|id_ed25519)(?:[._ -]|$)/i.test(name) ||
          /[A-Za-z0-9_-]{24}/.test(name))
        throw new RuleError('隠しファイル・認証関連の名前・パス・一部の特殊な名前は扱えません。');
      const kind = name.split('.').at(-1).toLowerCase();
      if (!formats.has(kind) || !['', 'text/plain', formats.get(kind)].includes(type))
        throw new RuleError('拡張子またはファイル形式が対象外です。変更して再試行せず、元の形式を確認してください。');
      return { name, type, size, kind };
    }
    function reason(text) {
      const line = text.normalize('NFKC');
      if (/\b(?:proxy-)?authorization\s*[:=]|\b(?:bearer|basic)\s+\S|\b(?:set-)?cookie\s*[:=]/i.test(line)) return '認証・Cookie';
      if (/(?:[a-z][\w+.-]{1,24}:\/\/|(?:^|[\s;])(?:server|data source|dsn)\s*=)/i.test(line)) return 'URL・接続先';
      if (/(?:pass(?:word|wd|phrase)?|token|secret|api[ _-]?key|access[ _-]?key|private[ _-]?key|credential|パスワード|秘密鍵|認証情報)["'\s]*[:=]/i.test(line)) return '認証設定';
      if (/\b(?:sk-|gh[pousr]_|github_pat_|AKIA|ASIA)[a-z0-9_-]{6,}/i.test(line) ||
          /[a-zA-Z0-9_+/-]{24}/.test(line)) return '識別子候補';
      if (/^\s*(?:export\s+)?[\w.-]+\s*=/.test(line)) return '設定値';
      if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(line)) return 'メールアドレス候補';
      return null;
    }
    function inspect(bytes) {
      if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 32768) throw new RuleError('サイズが対象外です。');
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
      catch { throw new RuleError('UTF-8 ではありません。'); }
      const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
      text = text.slice(bom.length);
      if (!text.trim() || /[\p{C}\u2028\u2029]/u.test(text.replace(/\r?\n|\t/g, '')) ||
          /^(?:%PDF-|PK\x03|\x7fELF|GIF8[79]a|-----BEGIN )/i.test(text))
        throw new RuleError('空白のみ、バイナリ、制御文字、または非対応の形式です。');
      if (/-----\s*(?:BEGIN|END)\b|PRIVATE[ _-]+KEY\b|\\\r?\n/i.test(text.normalize('NFKC')))
        throw new RuleError('鍵ブロックや継続行を含む形式には対応していません。');
      const rows = [];
      let offset = 0;
      while (offset < text.length) {
        const lf = text.indexOf('\n', offset);
        const end = lf < 0 ? text.length : lf;
        const crlf = lf >= 0 && text[end - 1] === '\r';
        const value = text.slice(offset, end - Number(crlf));
        if (rows.length >= 320 || value.length > 1024)
          throw new RuleError('320 行または 1 行 1,024 文字の上限を超えています。途中までの点検はできません。');
        const risk = reason(value);
        // Never retain a detected value in the review model.
        rows.push({ risk, preview: risk ? mask : value, eol: lf < 0 ? '' : crlf ? '\r\n' : '\n' });
        offset = end + 1;
      }
      return { rows, bom };
    }
    function render(review, extra) {
      let changes = 0;
      const lines = review.rows.map(({ risk, preview }) => {
        if (risk) { changes++; return mask; }
        return preview;
      });
      for (const index of extra) {
        const row = review.rows[index];
        if (!Number.isInteger(index) || !row || row.risk || !row.preview.trim() || row.preview === mask)
          throw new RuleError('行の選択をやり直してください。');
        lines[index] = mask;
        changes++;
      }
      const copy = review.bom + lines.map((line, i) => line + review.rows[i].eol).join('');
      return { changes, lines, copy };
    }
    function same(a, b) {
      return a.name === b.name && a.type === b.type && a.size === b.size &&
        a.digest.length === 32 && b.digest.length === 32 && a.digest.every((v, i) => b.digest[i] === v);
    }
    return { metadata, inspect, render, same, mask, RuleError };
  }

  // This function is serialized as static code. File content is never
  // interpolated into markup, CSS, attribute values, exceptions or messages.
  function reviewer(rules) {
    const by = id => document.getElementById(id);
    const choose = by('choose'), panel = by('panel');
    const status = by('status'), cancel = by('cancel'), warning = by('warning');
    const list = by('list'), check = by('check'), save = by('save'), consent = by('consent');
    let picker = by('file'), review, reading, url, generation = 0;
    const selected = new Set();
    function forget(message) {
      generation++;
      if (reading) reading.abort();
      reading = null;
      picker.value = '';
      review?.digest.fill(0);
      review = null;
      selected.clear();
      list.replaceChildren();
      by('filename').textContent = by('scope').textContent = by('delta').textContent = '';
      panel.hidden = true;
      choose.hidden = false;
      cancel.hidden = true;
      consent.checked = false;
      check.disabled = save.disabled = consent.disabled = true;
      status.textContent = message;
    }
    function revoke() {
      if (url) URL.revokeObjectURL(url);
      url = null;
    }
    function output() {
      const result = rules.render(review, selected);
      const name = review.name.normalize('NFKC').toLowerCase() === 'redacted-copy.txt'
        ? 'redacted-review.txt' : 'redacted-copy.txt';
      const size = new TextEncoder().encode(result.copy).length;
      return { ...result, name, summary: result.changes + ' 行を置換 ・ 出力 ' + size + ' バイト ・ 保存名の候補：' + name };
    }
    function refresh() {
      review.verified = false;
      save.disabled = true;
      consent.checked = false;
      const { changes, summary } = output();
      by('delta').textContent = summary;
      status.textContent = changes ? '全行を確認し、必要なら追加の行を選んでください。'
        : '候補がなくても安全とは限りません。変更のないファイルは保存できません。';
      check.disabled = consent.disabled = !changes;
    }
    function show() {
      by('filename').textContent = review.name;
      by('scope').textContent = 'UTF-8' + (review.bom ? '（BOM 含む）' : '') +
         ' ・ 全 ' + review.size + ' バイト ・ ' + review.rows.length + ' 行 ・ 省略なし' +
        (review.kind === 'txt' ? ' ・ テキスト' : ' ・ ログ／設定：特に注意');
      const fragment = document.createDocumentFragment();
      review.controls = [];
      review.rows.forEach(({ preview, risk }, i) => {
        const label = document.createElement('label');
        const box = document.createElement('input');
        const location = document.createElement('span');
        const line = document.createElement('code');
        box.type = 'checkbox';
        box.setAttribute('aria-label', (i + 1) + ' 行目を伏せる');
        box.checked = Boolean(risk);
        box.disabled = !!risk || !preview.trim() || preview === rules.mask;
        function paint() {
          location.textContent = (i + 1) + ' 行目 ・ ' + (risk || (box.checked ? '手動' : '変更なし'));
          line.textContent = box.checked ? rules.mask : preview;
          label.className = box.checked ? 'masked' : '';
        }
        box.onchange = () => {
          if (!review || panel.hidden || risk || box.disabled || list.children[i] !== label) return;
          if (box.checked) selected.add(i);
          else selected.delete(i);
          paint();
          refresh();
        };
        paint();
        label.append(box, location, line);
        review.controls.push({ label, box, line });
        fragment.append(label);
      });
      list.replaceChildren(fragment);
      list.scrollTop = 0;
      panel.hidden = false;
      refresh();
    }
    async function load(file) {
      const current = ++generation;
      cancel.hidden = false;
      choose.hidden = panel.hidden = true;
      status.textContent = 'この画面内で照合しています…';
      let bytes, digest;
      try {
        const info = rules.metadata(file);
        const buffer = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reading = reader;
          reader.onload = () => resolve(reader.result);
          reader.onerror = reader.onabort = () => reject(null);
          reader.readAsArrayBuffer(file);
        });
        bytes = new Uint8Array(buffer);
        if (current !== generation) return;
        reading = null;
        if (bytes.length !== info.size) throw null;
        digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
        if (current !== generation) return;
        if (review) {
          if (!rules.same(review, { ...info, digest })) {
            forget('ファイル名・種類・内容が一致しません。破棄しました。最新版を選んで点検し直してください。');
            return;
          }
          panel.hidden = false;
          review.verified = true;
          save.disabled = !consent.checked;
          status.textContent = '選び直したファイルと一致しました。保存するのは表示中の伏せ字版のみです。';
        } else {
          const data = rules.inspect(bytes);
          review = { ...info, ...data, digest };
          digest = null;
          show();
        }
      } catch (error) {
        if (current !== generation) return;
        // Expose only our own validation text, never a browser error/path.
        forget(error instanceof rules.RuleError ? error.message : '読み込めませんでした。選択内容は破棄しました。');
      } finally {
        bytes?.fill(0);
        digest?.fill(0);
      }
    }
    function request(recheck) {
      if (reading || (recheck ? !review || panel.hidden || check.disabled : review || choose.hidden || choose.disabled)) return;
      // Retire the previous match before the picker opens, not after hashing.
      const ticket = ++generation;
      if (review) review.verified = false;
      save.disabled = true;
      warning.textContent = '';
      // A late native change/cancel must belong to its original picker only.
      const next = picker.cloneNode(false);
      next.value = '';
      picker.replaceWith(next);
      picker = next;
      next.oncancel = () => {
        if (ticket === generation) forget('選択を取り消し、点検データを破棄しました。');
      };
      next.onchange = () => {
        // Even a cancelled picker can deliver a queued selection. Drop the
        // FileList on that input without looking at it or touching a new one.
        if (ticket !== generation) { next.value = ''; return; }
        const file = next.files.length === 1 ? next.files[0] : null;
        next.value = '';
        if (!file) return forget('1 件だけ選んでください。');
        void load(file);
      };
      next.click();
    }
    choose.onclick = () => request(false);
    check.onclick = () => request(true);
    consent.onchange = () => { save.disabled = !(review?.verified && consent.checked); };
    save.onclick = () => {
      if (!review?.verified || !consent.checked || panel.hidden || save.disabled || reading) return;
      // Consume the match before invoking any download callbacks.
      review.verified = false;
      save.disabled = true;
      try {
        const { copy, changes, name, lines, summary } = output();
        if (!changes || by('filename').textContent !== review.name || by('delta').textContent !== summary ||
            lines.length !== list.children.length || !review.controls.every(({ label, box, line }, i) =>
              list.children[i] === label && label.contains(box) && label.contains(line) &&
              line.textContent === lines[i] && box.checked === (!!review.rows[i].risk || selected.has(i)))) {
          forget('プレビューと保存内容が一致しません。ファイルを選び直してください。');
          return;
        }
        revoke();
        url = URL.createObjectURL(new Blob([copy], { type: 'text/plain;charset=utf-8' }));
        const link = document.createElement('a');
        link.download = name;
        link.href = url;
        link.click();
        forget('伏せ字版のダウンロードを要求しました。点検データは破棄しました。');
      } catch { forget('保存を開始できませんでした。点検データは破棄しました。'); }
      finally {
        const issued = url;
        setTimeout(() => { if (url === issued) revoke(); }, 0);
      }
    };
    cancel.onclick = () => { forget('点検を取り消し、データを破棄しました。'); choose.focus(); };
    for (const event of ['dragover', 'drop', 'paste']) document.addEventListener(event, e => {
      e.preventDefault();
      if (event !== 'dragover') forget('点検を中止し、データを破棄しました。');
      warning.textContent = 'ドロップ・貼り付けには対応していません。ファイル選択を使ってください。';
    });
    window.addEventListener('pagehide', () => { forget(''); revoke(); });
    if (!globalThis.crypto?.subtle) {
      choose.disabled = true;
      status.textContent = 'このブラウザでは内容版を照合できないため、点検できません。';
    }
  }

  // This HTML and its nonce are created before a file is picked. The frame
  // has neither same-origin access nor a messaging bridge to the DSH page.
  function frame() {
    const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
    const source = '(' + reviewer.toString() + ')((' + policy.toString() + ')())';
    return [
      '<!doctype html><html lang="ja"><meta charset="utf-8">',
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; base-uri \'none\'; form-action \'none\'; script-src \'nonce-' + nonce + '\'; style-src \'nonce-' + nonce + '\'">',
      '<style nonce="' + nonce + '">',
      ':root{font:14px/1.55 system-ui,sans-serif;color-scheme:light dark;color:CanvasText;background:Canvas}',
      '*{box-sizing:border-box}body{margin:0;padding:10px 18px 20px;overflow-wrap:anywhere}',
      'h2{font-size:15px;margin:12px 0 2px}p{margin:4px 0 8px}small{opacity:.85}',
      '.local,.notice{padding:10px 13px;border-radius:9px;background:#228a9121;margin:0 0 9px}',
      '.notice{background:#da9c1820}.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:9px 0}',
      'button{font:inherit;background:transparent;border:1px solid #8792a890;border-radius:8px;cursor:pointer;color:inherit;padding:7px 11px}',
      'button.primary{color:white;background:#235ac0;border-color:#235ac0}button:disabled{opacity:.56;cursor:not-allowed}',
      ':focus-visible{outline:2px solid #578ff1;outline-offset:1px}#status:empty,#warning:empty{display:none}',
      '#list{max-height:38vh;overflow:auto;border:1px solid #8998b468;border-radius:10px;margin-top:8px}',
      '#list label{display:grid;gap:7px;align-items:start;grid-template-columns:18px minmax(110px,26%) 1fr;padding:8px;border-top:1px solid #8998b431}',
      '#list label:first-child{border-top:0}#list label.masked{background:#da9c181a}code{white-space:pre-wrap;overflow-wrap:anywhere;tab-size:3}',
      'label:has(input:enabled){cursor:pointer}#list span{font-size:13px}#panel{margin-top:10px}',
      '@media(max-width:480px){body{padding:8px}#list label{grid-template-columns:18px 1fr}code{grid-column:2}}',
      '</style><body>',
      '<p class="local"><b>送信先：なし</b>　ブラウザ内のみ。DSH への添付、モデル・ツールへの送信は行いません。</p>',
      '<p class="notice"><b>標準の添付は保護しません。</b> 元ファイルをそのまま添付しないでください。検出は不完全です。機密情報や個人情報が残っていないか、出力する全行を確認してください。</p>',
      '<p>本人が選んだ UTF-8 の .txt / .log / .ini / .conf を 1 件だけ点検します。32 KiB、320 行、1 行 1,024 文字まで。隠しファイル・鍵・パス指定・ドロップは対象外です。</p>',
      '<input id="file" type="file" hidden accept=".txt,.log,.ini,.conf" autocomplete="off">',
      '<div class="row"><button id="choose" class="primary">ファイルを選択</button>',
      '<button id="cancel" hidden>取り消して消去</button><span role="status" id="status"></span></div>',
      '<p id="warning" role="alert"></p>',
      '<section id="panel" hidden><h2><bdi id="filename"></bdi></h2><p id="scope"></p>',
      '<h2>保存前の差分</h2><p>認証・設定値・URL などの候補は行全体を [REDACTED] に置換し、元の値は表示しません。追加で伏せる行にチェックしてください。</p>',
      '<div id="list" aria-label="出力する全行" tabindex="0"></div>',
      '<p id="delta" aria-live="polite"></p>',
      '<p><small>同じファイルをもう一度選び、名前・種類・全バイトを照合します。保存されるのは点検時の内容を伏せた別ファイルです。保存先と保管期間はご自身で管理してください。</small></p>',
      '<label><input type="checkbox" id="consent" disabled> 出力内容と検出漏れの可能性を確認した</label>',
      '<div class="row"><button id="check" disabled>同じファイルを選んで照合</button>',
      '<button id="save" class="primary" disabled>伏せ字版だけを保存</button></div></section>',
      '<script nonce="' + nonce + '">' + source + '</script></body></html>',
    ].join('');
  }

  window.__ModuleLoader__.load({
    id: 'dsh-tobkiri-file-redaction',
    factory(require) {
      const React = require('react'), h = React.createElement;
      const title = '添付前の伏せ字';
      function Launcher({ wide }) {
        const dialog = React.useRef(null);
        const [open, set] = React.useState(false);
        React.useLayoutEffect(() => {
          const node = dialog.current;
          if (open && node && !node.open) node.showModal();
        }, [open]);
        const reject = event => { event.preventDefault(); event.stopPropagation(); };
        return h(React.Fragment, null,
          h('button', {
            type: 'button', title, 'aria-label': title,
            onClick: () => set(true), style: {
              display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 10px',
              cursor: 'pointer', color: 'inherit', font: 'inherit', borderRadius: '8px',
            },
          }, h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
            strokeWidth: 1.7, 'aria-hidden': true, strokeLinejoin: 'round', strokeLinecap: 'round' },
          h('path', { d: 'M4 3h11l5 5v13H4zM14 3v6h6M8 9h2M8 17h6' }),
          h('path', { d: 'M8 13h8', strokeWidth: 3.2 })), wide ? title : null),
          open && h(Modal, { dialog, close: () => set(false), reject }));
      }
      function Modal({ dialog, close, reject }) {
        const [html] = React.useState(frame);
        return h('dialog', {
          ref: dialog, role: 'dialog', 'aria-modal': true, 'aria-label': title, onClose: close,
          onPasteCapture: reject, onDropCapture: reject, onDragOverCapture: reject,
          style: {
            margin: 'auto', padding: '0', width: 'min(760px,95vw)', height: 'min(820px,93dvh)', overflow: 'hidden',
            borderRadius: '14px', border: '1px solid #8998b480', boxShadow: '0 12px 44px #27354b47', colorScheme: 'light dark',
            color: 'CanvasText', background: 'Canvas',
          },
        }, h('header', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          gap: '8px', padding: '0 16px', height: '56px' } }, h('strong', { style: { fontSize: '17px' } }, title),
        h('button', {
          type: 'button', onClick: () => dialog.current.close(), style: {
            padding: '6px 9px', cursor: 'pointer', border: '1px solid #8998b480', borderRadius: '8px',
          },
        }, '閉じて破棄')),
        h('iframe', { title: 'ローカル点検', sandbox: 'allow-scripts allow-downloads', referrerPolicy: 'no-referrer',
          srcDoc: html, style: { width: '100%', height: 'calc(100% - 56px)', border: '0', display: 'block' } }));
      }
      function apply(ctx) {
        if (!['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname) ||
            window.__DSH_HOST_PATHS__ || !HTMLDialogElement.prototype.showModal) return;
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action', id: 'tobkiri-file-redaction', order: 92,
        }, Launcher));
      }
      return { inject: ['slots'], apply, policy };
    },
  });
})();
