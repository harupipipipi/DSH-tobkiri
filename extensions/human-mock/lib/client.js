// Hand-written Web bundle: React is supplied by DSH's platform module table.
// Nothing here is a chat provider. Keep all text inside one mounted tab.
window.__ModuleLoader__.load({
  id: 'dsh-tobkiri-human-mock',
  factory(require) {
    const { createElement: h, useEffect, useReducer, useRef } = require('react')
    const id = 'dsh-tobkiri-human-mock'
    const kind = 'tobkiri-human-mock'
    const slot = 'sidebar.right.pane.tab'
    const limit = 8192
    const maxPairs = 64
    const ja = window.navigator.language.startsWith('ja')
    const t = (en, jp) => ja ? jp : en
    const title = () => t('Human mock chat', '手動の模擬会話')
    const description = () => t('Play both sides in this tab. No model or tools.',
      'このタブだけで両役を入力。モデルもツールも使いません。')
    const user = t('Test user', 'テスト利用者')
    const human = t('Mock reply · human', '模擬応答・人が入力')

    function initial() {
      return { entries: [], draft: '', ended: false, showRecord: false }
    }

    // Internal actions only. Text never selects the role or invokes a command.
    // As in dsh-llm-mock, a reply is one plain text block. Do NOT stream it
    // into a real turn: neither role is evidence of inference or approval.
    function reduce(state, action) {
      if (state.ended) {
        if (action.type === 'restart') return initial()
        if (action.type === 'preview') return { ...state, showRecord: !state.showRecord }
        return state
      }
      if (action.type === 'end') return { ...state, draft: '', ended: true }
      if (action.type === 'edit') return { ...state, draft: action.text }
      const { draft, entries } = state
      if (action.type !== 'add' || action.index !== entries.length ||
          !draft.trim() || draft.length > limit) return state
      const entry = {
        number: entries.length + 1,
        source: entries.length % 2 ? 'human-as-model' : 'test-user',
        block: { type: 'text', text: draft },
      }
      return {
        ...initial(), entries: [...entries, entry], ended: entry.number === 2 * maxPairs,
      }
    }

    // Deliberately not a Session export. Only explicitly committed entries
    // are included. No normal Session ID, draft, score, tool call or receipt.
    function record(entries) {
      return JSON.stringify({
        format: 'tobkiri-human-mock/1',
        simulation: true,
        eligibleForEvaluation: false,
        unanswered: entries.length % 2 === 1,
        entries,
      }, null, 2)
    }

    const border = '1px solid color-mix(in srgb, currentColor 22%, transparent)'
    const column = { display: 'flex', flexDirection: 'column', gap: 10 }
    const field = {
      width: '100%', boxSizing: 'border-box', resize: 'vertical', padding: 10,
      border, borderRadius: 8, background: 'transparent', color: 'inherit', font: 'inherit',
    }

    function Rehearsal({ visible, signal }) {
      const [state, dispatch] = useReducer(reduce, undefined, initial)
      const log = useRef(null)
      const editor = useRef(null)
      const { entries, draft, ended, showRecord } = state
      const count = entries.length
      const replying = count % 2 === 1
      const tooLong = draft.length > limit
      const role = replying ? human : user

      useEffect(() => {
        if (visible && log.current) log.current.scrollTop = log.current.scrollHeight
      }, [count, visible])

      // Hidden tabs retain their own state, not a document-wide transcript.
      if (!visible || signal.aborted) return null
      function act(action) {
        if (!signal.aborted) dispatch(action)
      }
      function add() {
        act({ type: 'add', index: count })
        editor.current?.focus()
      }
      function button(label, click, disabled = false, primary = false) {
        return h('button', {
          type: 'button', disabled, onClick: click,
          style: {
            font: 'inherit', padding: '7px 12px', borderRadius: 8, border,
            color: primary ? '#fff' : 'inherit', background: primary ? '#175b57' : 'transparent',
            cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.55 : 1,
          },
        }, label)
      }

      const status = !ended ? t('Next: ', '次の入力：') + role
        : count === maxPairs * 2 ? t('Ended · 64 pairs', '64往復で終了')
        : replying ? t('Ended · last message unanswered', '終了・最後の入力は未回答')
        : t('Rehearsal ended', '模擬会話を終了しました')

      return h('section', {
        'aria-label': title(),
        style: { ...column, height: '100%', padding: 14, boxSizing: 'border-box',
          overflow: 'auto', lineHeight: 1.5, fontSize: 14 },
      },
      h('header', null,
        h('strong', null, t('LOCAL ONLY  /  ', 'ローカル限定  /  '), title()),
        h('div', { style: { fontSize: 13 } }, t(
          'Both sides are human. No sending, approval or scoring. Closing this tab or reloading clears the record.',
          '両方とも人の入力です。送信・承認・採点はしません。タブを閉じるか再読み込みすると記録は消えます。'))),
      h('div', {
        role: 'log', 'aria-label': t('Practice transcript', '模擬会話の記録'), ref: log,
        style: { ...column, flex: '1 1 auto', minHeight: 92, overflowY: 'auto', padding: '6px 0' },
      }, count === 0 ? h('p', { style: { opacity: 0.8 } },
        t('Write the test user’s message first. Then type the reply yourself.',
          '最初にテスト利用者の発言を追加し、次にモデル役として返答を入力します。'))
        : entries.map(entry => h('div', {
          key: entry.number,
          style: { padding: '8px 11px', border, borderRadius: 10,
            alignSelf: entry.source === 'test-user' ? 'flex-end' : 'flex-start',
            maxWidth: '91%', boxSizing: 'border-box',
            background: entry.source === 'test-user' ? 'transparent' : 'rgba(32,155,143,.12)' },
        },
        h('strong', { style: { fontSize: 12 } }, entry.number, ' · ', entry.source === 'test-user' ? user : human),
        h('div', { dir: 'auto', style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, entry.block.text)))),
      h('div', { role: 'status' }, status),
      !ended && h('textarea', {
        ref: editor, value: draft, rows: 3, style: field,
        'aria-label': role, 'aria-invalid': tooLong,
        autoComplete: 'off', spellCheck: false,
        placeholder: t('Plain text · Enter for a new line', 'テキストのみ・Enterで改行'),
        onChange: e => act({ type: 'edit', text: e.target.value }),
        // Never delegate the editor to the parent composer or attach a file.
        onKeyDown: e => e.stopPropagation(),
        onPaste: e => e.stopPropagation(),
        onDrop: e => { e.stopPropagation(); e.preventDefault() },
      }),
      tooLong && h('span', { role: 'alert' }, t('Over 8,192 characters. Shorten this entry.',
        '8,192文字を超えています。短くしてください。')),
      h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
        !ended && button(replying ? t('Add mock reply', '模擬応答を追加') : t('Add user message', '利用者の発言を追加'),
          add, !draft.trim() || tooLong, true),
        !ended && button(draft ? t('End & discard draft', '下書きを破棄して終了') : t('End rehearsal', '終了'),
          () => act({ type: 'end' })),
        ended && count > 0 && button(showRecord ? t('Hide JSON', 'JSONを隠す') : t('View local JSON', '記録をJSONで表示'),
          () => act({ type: 'preview' })),
        ended && button(t('Clear & start over', '記録を消してやり直す'), () => act({ type: 'restart' }))),
      showRecord && h('textarea', {
        readOnly: true, rows: 7, spellCheck: false, style: { ...field, fontFamily: 'monospace', fontSize: 12 },
        'aria-label': t('Simulation JSON', '模擬記録のJSON'), value: record(entries),
        onKeyDown: e => e.stopPropagation(),
      }))
    }

    function Body({ useTabInfo, sessionId }) {
      const { tab } = useTabInfo()
      // Page and session identity are used only as a React lifetime key.
      return h(Rehearsal, {
        key: JSON.stringify([sessionId, tab.id]), visible: tab.visible, signal: tab.signal,
      })
    }

    function apply(ctx) {
      // Do not block Web startup if this profile has no right sidebar.
      ctx.inject(['slots', 'sidebarRightTabs'], scope => {
        scope.effect(() => scope.slots.inject(slot, () =>
          scope.slots.register({ name: slot, key: id }, Body)), 'human-mock: body')
        scope.effect(() => scope.sidebarRightTabs.register({
          id, kind, title, keepMounted: true, guide: [{ id: 'open', order: 730, title, description }],
        }), 'human-mock: tab')
      })
    }

    return { inject: [], apply }
  },
})
