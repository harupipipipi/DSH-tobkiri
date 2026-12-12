// Included inside controls::script. The chat owner renders assistant steps
// and tools in ChatNodeSeat rows; user, steering and non-chat links keep the
// desktop's normal route. Never infer authorship from a URL or link text.
(function () {
  var approvedClick, card, pending;

  function labels() {
    var lang = (document.documentElement.lang || window.__DSH_LANG__ || '').toLowerCase();
    if (lang.startsWith('ja')) return {
      title: '外部リンクを開きますか？', label: '表示名', target: '実際のリンク先',
      cancel: 'キャンセル', copy: 'リンクをコピー', open: '開く', copied: 'コピーしました',
      failed: 'コピーできませんでした。リンク先を選択してコピーしてください。',
      stale: 'リンクが変更されました。もう一度選択してください。'
    };
    if (lang.startsWith('zh')) return {
      title: '打开外部链接？', label: '显示文字', target: '实际地址',
      cancel: '取消', copy: '复制链接', open: '打开', copied: '已复制',
      failed: '未能复制。请选择地址并手动复制。', stale: '链接已更改，请重新选择。'
    };
    return {
      title: 'Open external link?', label: 'Link text', target: 'Actual destination',
      cancel: 'Cancel', copy: 'Copy link', open: 'Open', copied: 'Link copied',
      failed: 'Could not copy. Select the address and copy it manually.',
      stale: 'This link changed. Select it again to review the new destination.'
    };
  }

  // A virtualized row can be reused while the dialog has focus. Check
  // again after restoring focus: that, too, can cause the view to update.
  function current(item) {
    return item.anchor.isConnected && item.anchor.href === item.href &&
      item.anchor.closest('[data-chat-flow-kind]') === item.row &&
      item.row.dataset.chatFlowKind === item.kind && item.row.dataset.chatNodeKey === item.key;
  }

  // Give DSH's MarkdownAnchor its ordinary primary click, once, so its
  // browser/sidebar preference still decides. A tool anchor without a
  // delegate falls back to the existing checked host verb, not a new tab.
  function follow(item) {
    if (item.direct) return openExternal(item.href);
    var click = new MouseEvent('click', { bubbles: true, cancelable: true, view: window });
    function fallback(event) {
      if (event !== click || event.defaultPrevented) return;
      event.preventDefault();
      openExternal(item.href);
    }
    approvedClick = click;
    window.addEventListener('click', fallback);
    try {
      item.anchor.dispatchEvent(click);
    } finally {
      window.removeEventListener('click', fallback);
      approvedClick = null;
    }
  }

  function buildCard() {
    var dialog = make('dialog', 'dsh-link-review', document.body);
    var style = make('style', '', dialog);
    style.textContent =
      '.dsh-link-review{width:min(440px,88vw);max-height:85vh;box-sizing:border-box;' +
      'overflow:auto;padding:22px;border:0;border-radius:16px;color:#20242c;background:#fff;' +
      'font:14px/1.45 system-ui,sans-serif;box-shadow:0 14px 55px #0003}' +
      '.dsh-link-review.dsh-wc-dark{color:#f3f4f6;background:#292a2e}' +
      '.dsh-link-review::backdrop{background:rgba(12,16,24,.42)}' +
      '.dsh-link-review h2{margin:0 0 16px;font:600 18px/1.3 system-ui,sans-serif}' +
      '.dsh-link-review small{display:block;font-size:12px;opacity:.78;margin:12px 0 4px}' +
      '.dsh-link-review .value{display:block;overflow-wrap:anywhere;user-select:text;' +
      '-webkit-user-select:text;unicode-bidi:isolate;max-height:15vh;overflow:auto}' +
      '.dsh-link-review code{font:13px/1.5 monospace;padding:10px;background:#8794b021;border-radius:7px}' +
      '.dsh-link-review footer{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}' +
      '.dsh-link-review button{font:inherit;border:0;border-radius:8px;padding:7px 12px;' +
      'background:#8794b021;color:inherit;cursor:pointer}' +
      '.dsh-link-review button:last-child{background:#3655d5;color:white}' +
      '.dsh-link-review button:focus-visible{outline:2px solid #7290ff;outline-offset:2px}' +
      '.dsh-link-review [role=status]{font-size:13px;margin:6px 0;min-height:1.5em}';
    paint(dialog);
    var title = make('h2', '', dialog);
    title.id = 'dsh-link-question';
    dialog.setAttribute('aria-labelledby', title.id);
    var label = make('small', '', dialog);
    var text = make('div', 'value', dialog);
    text.dir = 'auto';
    var destination = make('small', '', dialog);
    var origin = make('strong', 'value', dialog);
    var address = make('code', 'value', dialog);
    address.id = 'dsh-link-destination';
    origin.dir = address.dir = 'ltr';
    dialog.setAttribute('aria-describedby', address.id);
    var status = make('div', '', dialog);
    status.setAttribute('role', 'status');
    var actions = make('footer', '', dialog);
    var cancel = make('button', '', actions);
    var copy = make('button', '', actions);
    var open = make('button', '', actions);
    cancel.type = copy.type = open.type = 'button';

    function dismiss() {
      var item = pending;
      pending = null;
      dialog.close();
      if (item && item.anchor.isConnected) item.anchor.focus({ preventScroll: true });
    }
    cancel.addEventListener('click', dismiss);
    dialog.addEventListener('cancel', function (event) {
      event.preventDefault();
      dismiss();
    });
    window.addEventListener('keydown', function (event) {
      if (!pending) return;
      // Escape belongs to this dialog, not to DSH's stop shortcut.
      if (event.key === 'Escape') {
        event.stopImmediatePropagation();
        event.preventDefault();
        dismiss();
      } else if (event.key === 'Tab') {
        var last = open.disabled ? copy : open;
        if (document.activeElement !== (event.shiftKey ? cancel : last)) return;
        event.preventDefault();
        (event.shiftKey ? last : cancel).focus();
      }
    }, true);
    copy.addEventListener('click', function () {
      var item = pending;
      if (!item) return;
      copyText(item.href, function (ok) {
        if (pending !== item) return;
        status.textContent = ok ? item.words.copied : item.words.failed;
        copy.focus();
      }, dialog);
    });
    open.addEventListener('click', function (event) {
      var item = pending;
      if (!item || !event.isTrusted) return;
      if (!current(item)) {
        status.textContent = item.words.stale;
        open.disabled = true;
        cancel.focus();
        return;
      }
      dismiss();
      if (current(item)) follow(item);
    });

    return function (item) {
      var words = item.words;
      title.textContent = words.title;
      label.textContent = words.label;
      text.textContent = item.anchor.textContent.trim() || item.anchor.getAttribute('aria-label') ||
        item.anchor.querySelector('img[alt]')?.alt || '—';
      destination.textContent = words.target;
      origin.textContent = item.origin;
      address.textContent = item.href;
      text.scrollTop = origin.scrollTop = address.scrollTop = 0;
      status.textContent = '';
      open.disabled = false;
      cancel.textContent = words.cancel;
      copy.textContent = words.copy;
      open.textContent = words.open;
      if (!dialog.showModal) return; // No navigation without a working modal.
      dialog.showModal();
      pending = item;
      cancel.focus();
    };
  }

  function activate(event) {
    if (event === approvedClick || event.defaultPrevented) return;
    if (event.type === 'auxclick' && event.button !== 1) return;
    if (event.type === 'click' && event.button > 1) return;
    var target = event.target.closest ? event.target : event.target.parentElement;
    var anchor = target && target.closest('a[href]');
    if (!anchor || !isExternal(anchor.href)) return;
    var row = anchor.closest('[data-chat-flow-kind]');
    var kind = row && row.dataset.chatFlowKind;
    var primary = event.type === 'click' && event.button === 0;
    var generated = kind === 'assistant-step' || kind === 'tool-call' || kind === 'submitted-plan';
    if (!generated && !primary) return;

    event.preventDefault();
    event.stopPropagation();
    if (!generated) return openExternal(anchor.href);
    if (pending) return;
    var url = new URL(anchor.href);
    // Match the host's is_web_link. No fetch, favicon, image clone, or
    // preview anchor: even a label that looks like markup stays inert text.
    if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) return;
    if (!card) card = buildCard();
    card({
      anchor: anchor, href: url.href, row: row, kind: kind, key: row.dataset.chatNodeKey, words: labels(),
      origin: url.protocol === 'mailto:' ? 'mailto:' : url.origin,
      direct: !primary || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
        url.protocol === 'mailto:'
    });
  }
  document.addEventListener('click', activate, true);
  document.addEventListener('auxclick', activate, true);
  document.addEventListener('contextmenu', activate, true);
})();
