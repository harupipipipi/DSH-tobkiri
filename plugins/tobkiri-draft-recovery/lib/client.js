// Runs outside the React tree: a broken root cannot render a recovery slot.
window.__ModuleLoader__.load({
  id: 'tobkiri-draft-recovery',
  factory() {
    const owner = () => window.__DSH_REMOTE_ACCESS__?.type === 'baseline' &&
      window.__DSH_REMOTE_ACCESS__.owner === true;

    function element(parent, tag, text = '') {
      const node = document.createElement(tag);
      node.textContent = text;
      parent.append(node);
      return node;
    }

    function backup(key) {
      try {
        const raw = sessionStorage.getItem(key);
        if (raw === null) return null;
        const entry = JSON.parse(raw);
        if (typeof entry?.text === 'string' && entry.text && typeof entry.attachments === 'boolean' &&
            Number.isSafeInteger(entry.at) && entry.at > 0) return entry;
      } catch { /* Do not overwrite an unreadable copy. */ }
      return undefined;
    }

    function install(ctx) {
      const current = ctx.uiSession.adapter.current;
      let release = () => {};
      let show = () => {};
      let awaitingSession = false;

      function connect() {
        release();
        show = () => {};
        if (!owner()) return;
        const view = current.getSnapshot();
        const binding = view.key ? ctx.sessions.binding(view.key) : undefined;
        const key = binding && 'tobkiri-draft-recovery.v1.' + view.key;
        const active = () => owner() && current.getSnapshot() === view &&
          (!binding || (ctx.sessions.binding(view.key) === binding &&
            binding.ctx === view.ctx && !binding.session.getSnapshot().removed &&
            ctx.sessions.retainInfo(view.key).getSnapshot().retainedBy.mainView > 0));
        if (!active()) return;

        let panel, badge, stopInput, preview;
        let incident = false;
        function close() {
          stopInput?.();
          stopInput = undefined;
          if (preview) preview.value = '';
          panel?.remove();
          panel = undefined;
          if (badge) badge.hidden = false;
        }
        const stopSession = binding?.session.subscribe(() => { if (!active()) disconnect(); });
        function disconnect() {
          if (release !== disconnect) return;
          release = () => {};
          close();
          badge?.remove();
          stopSession?.();
          show = () => {};
        }
        release = disconnect;

        function button(parent, label, fn) {
          const b = element(parent, 'button', label);
          b.type = 'button';
          b.style.cssText = 'cursor:pointer; padding:8px 12px; margin:4px; border:1px solid #748099; border-radius:8px; font:inherit';
          b.addEventListener('click', event => {
            if (event.isTrusted && b.isConnected && active()) fn();
          });
          return b;
        }

        function showBadge() {
          if (!badge) {
            badge = button(document.body, '草稿の復旧', () => show(false));
            badge.style.cssText += ';position:fixed;z-index:2147483646;inset:auto 16px 16px auto;background:#203451;color:white';
          }
          badge.hidden = !!panel;
        }

        show = crashed => {
          if (!active()) return;
          if (panel && (!crashed || incident)) return;
          if (panel) close();
          incident ||= crashed;
          awaitingSession = incident && !binding;
          showBadge();
          badge.hidden = true;
          panel = element(document.body, 'dialog');
          panel.lang = 'ja';
          panel.setAttribute('aria-label', '草稿の復旧');
          panel.style.cssText = 'position:fixed; margin:auto; padding:22px; border:1px solid #93a4ba; border-radius:16px;' +
            'max-width:min(32rem,85vw); max-height:82vh; overflow:auto; color:#162336; background:white;' +
            'box-shadow:0 10px 40px #15264140; font:15px/1.55 system-ui,sans-serif; color-scheme:light';
          const title = element(panel, 'h2', incident ? '画面を表示できませんでした' : '退避した草稿');
          title.style.cssText = 'font-size:1.25em;margin:0';
          let input;
          // A failure during Session assembly may leave no usable editor.
          try { if (binding) input = ctx.conversation.input.for(binding.ctx); }
          catch { /* Leave retry available without looking up any other draft. */ }
          const summary = element(panel, 'p');
          summary.role = 'status';
          const actions = element(panel, 'div');
          const message = element(panel, 'p');
          message.role = 'status';
          preview = element(panel, 'textarea');
          preview.readOnly = true;
          preview.spellcheck = false;
          preview.autocomplete = 'off';
          preview.hidden = true;
          preview.style.cssText = 'width:100%;box-sizing:border-box;min-height:7em;font:inherit';
          const reveal = (text, label) => {
            preview.setAttribute('aria-label', label);
            preview.value = text;
            preview.hidden = false;
            preview.focus();
            preview.select();
          };
          const warning = element(panel, 'label');
          const consent = element(warning, 'input');
          consent.type = 'checkbox';
          warning.append('必要な本文を控えました。再読み込みで他の会話も含め添付や未保存の入力が失われる場合があります。');
          const retryRow = element(panel, 'div');
          let last;
          function restart(reset) {
            const now = input?.state.getSnapshot();
            if (!consent.checked || consent.disabled || changed(now)) return refresh();
            if (reset) {
              try { localStorage.removeItem('dsh.layout.widths'); }
              catch { message.textContent = 'パネル幅を初期化できません。設定を変えずに再試行できます。'; return; }
            }
            location.reload();
          }
          const retry = button(retryRow, '再読み込みして再試行', () => restart(false));
          const reset = button(retryRow, '左右のパネル幅だけ初期化して再試行', () => restart(true));
          const other = element(panel, 'div');
          button(other, '閉じる', close);
          button(other, '診断コードを表示', () => {
            preview.hidden = true;
            preview.value = '';
            diagnostic.textContent = 'DSH-WEB-RENDER：画面の描画に失敗しました。診断の送信は行いません。';
          }).hidden = !incident;
          const diagnostic = element(panel, 'p');

          function changed(state) {
            return last?.draftRev !== state?.draftRev || last?.draft !== state?.draft ||
              last?.phase !== state?.phase || last?.attachmentIds !== state?.attachmentIds;
          }
          function refresh() {
            if (!panel || !active()) return;
            preview.hidden = true;
            preview.value = message.textContent = '';
            consent.checked = false;
            actions.replaceChildren();
            const state = last = input?.state.getSnapshot();
            const busy = state && !['plain', 'claimed'].includes(state.phase);
            warning.hidden = retryRow.hidden = !incident;
            consent.disabled = !!busy;
            retry.disabled = reset.disabled = true;
            if (!state) {
              summary.textContent = '現在の会話を特定できないため、草稿を取得できません。';
              return;
            }
            const saved = backup(key);
            const attached = state.attachmentIds.length > 0;
            summary.textContent = (busy ? '送信処理中のため、確定するまで待ってください。' :
              state.draft ? '入力欄に本文があります。' : '入力欄に本文はありません。') +
              (attached || saved?.attachments ? ' 添付ファイルは退避できません。' : '') +
              ' 退避はこのタブの平文のみです。参照や引用は文字に変わります。';
            if (state.draft) {
              button(actions, '入力中の本文を表示して手動でコピー', () => reveal(state.draft, '入力中の本文'));
            }
            if (saved === undefined) {
              message.textContent = '退避先を利用できません。必要な本文は手動で控えてください。';
            } else if (saved) {
              element(actions, 'p', new Date(saved.at).toLocaleString('ja') +
                ' の退避があります。送信状況は履歴で確認してください。自動送信はしません。');
              if (state.draft && state.draft !== saved.text) {
                message.textContent = '今の入力は退避内容と異なります。上書きしないため、必要な本文は手動で控えてください。';
              }
              const stillSaved = () => {
                const now = backup(key);
                return now?.text === saved.text && now.at === saved.at;
              };
              button(actions, '退避した本文を表示', () => reveal(saved.text, '退避した本文'));
              button(actions, '空の入力欄に戻す', () => {
                // Keep is an atomic guard in the shell, not just a button state.
                if (!stillSaved() || !input.canInsertReferences() || input.state.getSnapshot().phase !== 'plain') return refresh();
                const result = ctx.conversation.input.requestDraftInitialization(binding, {
                  prompt: saved.text, whenDraftExists: 'keep',
                });
                message.textContent = result === 'applied' ? '草稿に戻しました。送信はしていません。' : '入力欄は変更していません。';
              }).disabled = state.phase !== 'plain' || !!state.draft || attached;
              const remove = button(actions, '退避だけを削除', () => {
                if (remove.textContent !== '削除を確定') { remove.textContent = '削除を確定'; return; }
                if (!stillSaved()) return refresh();
                try { sessionStorage.removeItem(key); }
                catch { message.textContent = '削除できませんでした。'; return; }
                refresh();
                if (!incident) { close(); badge.remove(); badge = undefined; }
              });
            } else if (state.draft && !busy) {
              button(actions, 'このタブに本文を退避', () => {
                if (changed(input.state.getSnapshot()) || backup(key) !== null) return refresh();
                try {
                  sessionStorage.setItem(key, JSON.stringify({ text: state.draft, at: Date.now(), attachments: attached }));
                  refresh();
                  if (backup(key)?.text === state.draft) message.textContent = 'このタブに本文を退避しました。';
                } catch { message.textContent = '退避できません。本文を表示して手動で控えてください。'; }
              });
            }
          }
          consent.onchange = () => { retry.disabled = reset.disabled = !consent.checked; };
          stopInput = input?.state.subscribe(() => { if (changed(input.state.getSnapshot())) refresh(); });
          panel.addEventListener('cancel', close);
          refresh();
          panel.showModal();
        };
        if (awaitingSession) show(true);
        else if (key && backup(key)) showBadge();
      }

      const stopCurrent = current.subscribe(connect);
      connect();
      const stopErrors = ctx.slots.onEntryError((slot, registration) => {
        if (slot === 'root' || (slot === 'main' && registration.options?.key === 'conversation') ||
            slot === 'main.conversation' ||
            slot === 'factory:conversation.content' || slot.startsWith('conversation.')) show(true);
      });
      // React's uncaught root errors use reportError, not the slot channel.
      // Ignore ordinary errors while the app or its boot page is still present.
      function onError(event) {
        if (event.target === window && event instanceof ErrorEvent &&
            document.getElementById('root')?.childElementCount === 0) show(true);
      }
      window.addEventListener('error', onError);
      return () => {
        window.removeEventListener('error', onError);
        stopErrors();
        stopCurrent();
        release();
      };
    }

    function apply(ctx) {
      if (window !== window.top || !owner() || !['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) return;
      ctx.inject(['slots', 'uiSession', 'sessions', 'conversation'], scope => {
        scope.effect(() => install(scope), 'tobkiri: local draft recovery');
      });
    }
    return { inject: [], apply };
  },
});
