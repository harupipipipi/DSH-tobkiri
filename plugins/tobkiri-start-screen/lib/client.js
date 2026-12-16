window.__ModuleLoader__.load({
  id: 'tobkiri-start-screen',
  factory(require) {
    const { createElement: h, useRef, useState } = require('react');
    const supported = new Set(['0.3.0-rc.1', '0.3.0-rc.3']);
    const known = [
      { id: 'plugins', extension: '@deepseek-ai/dsh-client-ui-plugin-manager', label: 'プラグイン' },
      { id: 'schedules', extension: '@deepseek-ai/dsh-client-ui-schedule', label: '自動化タスク' },
    ];

    async function request(input, signal = AbortSignal.timeout(6000)) {
      const response = await fetch('/tobkiri/start-screen', {
        method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
      });
      if (!response.ok) throw Error(response.status === 409 ? 'stale' : 'unavailable');
      return response.json();
    }

    // The raw ledger includes shadowed registrations. The renderer's current
    // winner alone would silently pick one of several contributors.
    function available(ctx, view, id) {
      const panel = known.find(item => item.id === id);
      const version = ctx.modules.manifest.release?.version;
      if (!panel || !supported.has(version)) return false;
      const choices = view.choices.filter(item => item.id === id);
      const rows = ctx.modules.manifest.modules.filter(item => item.id === panel.extension);
      if (choices.length !== 1 || choices[0].extension !== panel.extension || choices[0].version !== version ||
          rows.length !== 1 || rows[0].rev !== choices[0].rev) return false;
      const sync = ctx.modules.entries.state.getSnapshot();
      if (sync.syncing || sync.failures.some(entry => entry.id === panel.extension)) return false;
      return [['main', 'key'], ['sidebar.panellist', 'id']].every(([slot, key]) => {
        const entries = ctx.slots.entries(slot);
        // Routes are never normalized into a panel. A malformed or ambiguous
        // registration leaves startup to the standard shell.
        if (entries.some(e => !/^[a-z][a-z0-9._-]{0,63}$/.test(e.options[key] ?? ''))) return false;
        const hits = entries.filter(entry => entry.options[key] === id);
        return hits.length === 1 && hits[0].module === panel.extension &&
          ctx.slots.entriesOfSlot(slot).includes(hits[0]);
      });
    }

    function restore(ctx) {
      // Only the initial page boot, not a later HMR install or reconnection.
      if (document.readyState === 'complete') return () => {};
      const lifetime = new AbortController();
      const pending = new AbortController();
      const cancel = () => pending.abort();
      const current = () => ctx.layout.panelInfo.getSnapshot().activePanelId;
      for (const event of ['pointerdown', 'keydown', 'wheel', 'popstate', 'hashchange']) {
        window.addEventListener(event, cancel, { capture: true, passive: true, signal: pending.signal });
      }
      let opened;
      const watch = () => {
        if (opened && current() !== opened.selected) opened = undefined;
        if (opened && !available(ctx, opened, opened.selected)) {
          opened = undefined;
          ctx.layout.selectPanel(null);
        }
      };
      const off = [
        ctx.layout.panelInfo.subscribe(() => {
          if (current() !== null) cancel();
          if (opened && current() !== opened.selected) opened = undefined;
        }),
        ctx.slots.subscribe('main', watch),
        ctx.slots.subscribe('sidebar.panellist', watch),
      ];
      window.addEventListener('load', async () => {
        if (current() !== null || pending.signal.aborted) return;
        try {
          const signal = AbortSignal.any([pending.signal, lifetime.signal, AbortSignal.timeout(2500)]);
          const view = await request({ action: 'read' }, signal);
          if (signal.aborted || current() !== null || !available(ctx, view, view.selected)) return;
          opened = view;
          ctx.layout.selectPanel(view.selected);
        } catch { /* Ordinary startup is always the fallback. */ }
        finally { cancel(); }
      }, { once: true, signal: pending.signal });
      return () => {
        lifetime.abort();
        cancel();
        off.forEach(dispose => dispose());
      };
    }

    const css = '.tss-open,.tss button{color:inherit;font:inherit;border:1px solid var(--dsw-alias-border-l1,#8886);'
      + 'border-radius:8px;background:none;padding:6px 10px;white-space:normal;cursor:pointer}'
      + '.tss-open{display:flex;gap:7px;align-items:center;border:none}.tss-open:hover,.tss button:not(:disabled):hover{background:#8495aa22}'
      + '.tss{margin:auto;width:min(480px,92vw);max-height:88dvh;overflow:auto;padding:20px;box-sizing:border-box;'
      + 'border:1px solid var(--dsw-alias-border-l1,#8886);border-radius:18px;box-shadow:0 18px 70px #0003;'
      + 'color:var(--dsw-alias-label-primary,CanvasText);background:var(--dsw-alias-bg-layer-2,Canvas);'
      + 'font:14px/1.6 system-ui;white-space:normal;overflow-wrap:anywhere;text-align:left}'
      + '.tss::backdrop{background:#10182066}.tss h2{font-size:19px;margin:0}.tss p{margin:9px 0}'
      + '.tss fieldset{min-width:0;margin:15px 0;padding:0;border:0}.tss label{display:flex;gap:10px;margin:6px 0;border-radius:10px;padding:10px;cursor:pointer;background:#8495aa14}'
      + '.tss input{appearance:auto;width:17px;height:17px;margin:3px 0;flex:none}.tss small{display:block;font-size:12px}'
      + '.tss footer{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;margin-top:14px}'
      + '.tss button:disabled{opacity:.5;cursor:default}.tss .tss-save:not(:disabled){background:#165bc2;color:white}';

    function Picker({ wide, live, back }) {
      const sheet = useRef(null), seq = useRef(0), writing = useRef(false);
      const [view, setView] = useState(null), [choice, choose] = useState('');
      const [note, tell] = useState(''), [busy, setBusy] = useState(false);
      function active(data) {
        return live(data, data.selected) ? data.selected : '';
      }
      async function show() {
        const turn = ++seq.current;
        setView(null);
        tell('確認中…');
        sheet.current.showModal();
        try {
          const data = await request({ action: 'read' });
          if (turn !== seq.current || !sheet.current?.open) return;
          const selected = active(data);
          choose(selected);
          setView(data);
          const issue = data.status === 'invalid' ? '画面 ID、拡張、版の組み合わせを確認できません。'
            : data.status === 'missing' ? '指定した拡張は未導入・無効、または対象外の版です。'
            : '登録の重複、または表示できない画面です。';
          tell(data.status !== 'default' && !selected
            ? issue + '通常起動します。再選択または解除してください。' : '');
        } catch { if (turn === seq.current) tell('この環境では設定を確認できません。通常起動します。'); }
      }
      async function save() {
        if (!view || writing.current) return;
        if (choice && !live(view, choice)) return tell('候補が変わりました。画面を開き直してください。');
        writing.current = true;
        setBusy(true);
        try {
          const data = await request(choice
            ? { action: 'save', token: view.token, id: choice }
            : { action: 'clear', token: view.token });
          setView(data);
          choose(active(data));
          tell(data.status === 'default' ? '設定を解除しました。次回は通常起動します。'
            : active(data) ? '保存しました。次回の起動から適用します。' : '画面を確認できないため通常起動します。');
        } catch (error) {
          setView(null);
          tell(error.message === 'stale' ? '設定や候補が変わりました。開き直してください。'
            : '保存結果を確認できません。開き直してください。');
        } finally {
          writing.current = false;
          setBusy(false);
        }
      }
      const close = () => sheet.current.close();
      return h('div', null, h('style', null, css),
        h('button', { className: 'tss-open', type: 'button', title: '起動画面', 'aria-label': '起動画面', onClick: show },
          h('svg', { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, 'aria-hidden': true },
            h('rect', { x: 3, y: 4, width: 18, height: 16, rx: 3 }), h('path', { d: 'M3 9h18M9 9v11' })),
          wide && '起動画面'),
        h('dialog', { ref: sheet, className: 'tss', 'aria-label': '起動画面',
          onCancel: e => { if (writing.current) e.preventDefault(); } },
          h('h2', null, '起動画面'),
          view && h('div', null,
            h('p', null, '現在のプロファイル：', h('strong', null, view.profile)),
            h('fieldset', { disabled: busy }, h('legend', null, '次回から最初に表示する画面'),
              [{ id: '', label: '通常起動（会話）' }, ...known].map(({ id, label, extension }) => {
                const ready = !id || live(view, id);
                return h('label', { key: id },
                  h('input', { type: 'radio', name: 'tobkiri-panel', checked: choice === id,
                    'aria-label': label, disabled: !ready, onChange: () => { choose(id); tell(''); } }),
                  h('span', null, label, h('small', null,
                    !id ? '起動画面の指定を解除' : ready ? extension + ' · ' + view.choices.find(candidate => candidate.id === id).version : '未導入・登録の重複・版違い')));
              })),
            h('p', null, 'ツールやファイルの権限は変わりません。別のプロファイルは DSH 起動時に --profile で選びます。')),
          h('div', { role: 'status' }, note),
          h('footer', null,
            h('button', { type: 'button', disabled: busy, onClick: () => { close(); back(); } }, '会話に戻る'),
            h('button', { type: 'button', disabled: busy, onClick: close }, '閉じる'),
            view && h('button', { type: 'button', className: 'tss-save', disabled: busy ||
              (choice ? choice === view.selected : view.status === 'default'), onClick: save },
              choice ? '起動画面を保存' : '設定を解除'))));
    }

    function apply(ctx) {
      if (!['127.0.0.1', '[::1]', 'localhost'].includes(location.hostname)) return;
      ctx.inject(['layout', 'modules', 'slots'], scope => {
        scope.effect(() => restore(scope), 'start-screen: one initial navigation');
        scope.slots.inject('sidebar.footer.action', () => scope.slots.register({
          name: 'sidebar.footer.action', id: 'tobkiri-start-screen',
          inject: () => ({ live: (view, id) => available(scope, view, id), back: () => scope.layout.selectPanel(null) }),
        }, Picker));
      });
    }
    return { inject: [], apply };
  },
});
