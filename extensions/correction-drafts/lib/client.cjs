// Classic DSH browser bundle. The local CLI imports the same data contract
// under Node; it never boots the editor or loads user files as modules.
;(() => {
  const format = 'tobkiri-correction/1'
  const suffix = '.correction-draft.json'
  const maxBytes = 32 * 1024
  const fields = {
    correction: ['選んだ訂正だけ', 2048, 4, '選択ボタンを押すか、必要な箇所だけ貼り付け'],
    source: ['由来（自分用のメモ）', 160, 1, '例：週報の表記を直したとき'],
    project: ['対象のGitプロジェクト（絶対パス）', 1024, 1, '例：/Users/me/work/sample'],
    name: ['Skill名の末尾（英小文字・数字・ハイフン）', 48, 1, '例：weekly-report'],
    when: ['利用場面', 180, 1, '例：週報の集計表を作るとき'],
    rule: ['使う手順（自分で書く）', 2048, 4, '例：日付を年・月・日の順に揃え、各列の単位を確認する。'],
  }
  const empty = () => ({
    format, enabled: false, correction: '', source: '', project: '', name: '', when: '', rule: '',
  })
  const skillName = draft => 'tobkiri-fix-' + draft.name

  function check(draft) {
    // Only plain strings and fixed flags, never a manifest or history payload.
    if (draft?.format !== format || draft.enabled !== false ||
        Object.keys(draft).length !== Object.keys(empty()).length) {
      throw Error('この形式の無効草稿だけを開けます。')
    }
    for (const [key, [label, limit, rows]] of Object.entries(fields)) {
      const value = draft[key]
      if (!Object.hasOwn(draft, key) || typeof value !== 'string' || !value.trim() || value.length > limit ||
          (rows === 1 && value.includes('\n'))) throw Error(label + 'を確認してください。')
      if (!value.isWellFormed() || /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(value)) {
        throw Error('制御文字を取り除いてください。')
      }
      // A guardrail, not a claim that arbitrary personal data can be recognized.
      if (/-----BEGIN [^-\n]*PRIVATE KEY-----|(?:\bbearer\s+|(?:api[_ -]?key|token|password|secret)["']?\s*[:=]\s*)\S+|\b(?:sk-|gh[pousr]_|github_pat_)[a-z0-9_-]{12}/i.test(value)) {
        throw Error('秘密らしき文字列があります。内容を伏せてください。')
      }
    }
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(draft.name)) throw Error('Skill名には小文字と数字、区切りに - を使えます。')
    if (!/^(?:\/[^/]|[a-z]:[\\/][^\\/])/i.test(draft.project) ||
        draft.project.split(/[\\/]/).some(part => part === '..' || part === '.')) {
      throw Error('対象プロジェクトの絶対パスを指定してください。')
    }
    return draft
  }

  function parse(text) {
    let draft
    try { draft = JSON.parse(text) } catch { throw Error('無効なJSONです。') }
    return check(draft)
  }

  function skill(draft) {
    check(draft)
    // Deliberately exclude raw correction, provenance and project path.
    return [
      '---', 'name: ' + skillName(draft), 'description: ' + JSON.stringify(draft.when),
      'disable-model-invocation: true', 'user-invocable: true', '---', '', draft.rule.trim(), '',
    ].join('\n')
  }

  if (typeof window === 'undefined') {
    module.exports = { parse, skill, skillName, suffix, maxBytes }
    return
  }

  const id = 'dsh-tobkiri-correction-drafts'
  window.__ModuleLoader__.load({ id, factory(require) {
    const { createElement: h, useState, useRef, useEffect } = require('react')
    const title = () => '訂正からSkill草稿'
    const slot = 'sidebar.right.pane.tab'
    const border = '1px solid color-mix(in srgb, currentColor 25%, transparent)'
    const inputStyle = { border, borderRadius: 7, background: 'transparent', color: 'inherit',
      padding: 8, font: 'inherit', boxSizing: 'border-box', width: '100%', resize: 'vertical' }

    function Editor({ visible, signal }) {
      const [draft, setDraft] = useState(empty)
      const [review, setReview] = useState(false)
      const [notice, setNotice] = useState('')
      const revision = useRef(0)
      const pane = useRef(null)
      useEffect(() => () => { revision.current++ }, [visible, signal])
      useEffect(() => { if (pane.current) pane.current.scrollTop = 0 }, [review])
      if (!visible || signal.aborted) return null

      function change(next) {
        revision.current++
        setNotice('')
        setDraft(next)
        setReview(false)
      }

      function select() {
        const selection = window.getSelection()
        if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) {
          return setNotice('訂正を1か所選ぶか、欄に直接貼り付けてください。')
        }
        const text = selection.toString()
        if (!text.trim() || text.length > fields.correction[1]) return setNotice('2,048文字以内の訂正を選んでください。')
        change({ ...draft, correction: text })
      }

      async function open(event) {
        const file = event.target.files[0]
        event.target.value = ''
        if (!file) return
        const ticket = ++revision.current
        try {
          if (!file.name.endsWith(suffix) || file.size > maxBytes) throw Error('このツールで保存した草稿を選んでください。')
          const text = await file.text()
          if (!signal.aborted && ticket === revision.current) change(parse(text))
        } catch (error) {
          if (!signal.aborted && ticket === revision.current) setNotice(error.message)
        }
      }

      function preview() {
        try {
          check(draft)
          revision.current++
          setNotice('')
          setReview(true)
        } catch (error) { setNotice(error.message) }
      }

      function save() {
        if (signal.aborted || !review) return
        const blob = new Blob([JSON.stringify(check(draft), null, 2) + '\n'], { type: 'application/json' })
        const link = document.createElement('a')
        link.download = window.crypto.randomUUID() + suffix
        link.href = URL.createObjectURL(blob)
        try {
          link.click()
          setNotice('保存をリクエストしました。ダウンロード先を確認してください。まだ無効です。')
        } finally { setTimeout(() => URL.revokeObjectURL(link.href), 1000) }
      }

      function button(label, action, props = {}) {
        return h('button', { type: 'button', style: { ...inputStyle, width: 'auto', cursor: 'pointer' },
          onClick: action, ...props }, label)
      }
      const pre = value => h('pre', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
        padding: 10, margin: 0, border, borderRadius: 8 } }, value)
      return h('section', {
        'aria-label': title(), lang: 'ja', ref: pane,
        style: { display: 'flex', flexDirection: 'column', gap: 12, boxSizing: 'border-box',
          padding: 14, height: '100%', overflowY: 'auto', fontSize: 14, lineHeight: 1.5 },
        onKeyDown: e => e.stopPropagation(), onPaste: e => e.stopPropagation(),
        onDrop: e => { e.stopPropagation(); e.preventDefault() },
      },
      h('strong', null, '無効の草稿 · この端末のみ'),
      h('div', null, '会話の取得やフィードバック送信はしません。秘密や個人情報を除いてください。'),
      review ? h('div', null,
        h('p', null, '保存するJSON（原文・由来を含む）'),
        pre(JSON.stringify(draft, null, 2)),
        h('p', null, '別途有効化した場合だけ：対象プロジェクトで /' + skillName(draft) + ' と入力すると使えます。'),
        pre(skill(draft)),
        h('p', null, '同期しない個人用フォルダーに保存してください。再保存は別ファイルです。'),
        button('無効のJSONを保存', save), ' ', button('編集に戻る', () => change(draft)))
        : h('div', { style: { display: 'grid', gap: 10 } },
          !Object.keys(fields).some(k => draft[k]) && h('label', null, '保存済みの草稿を開く',
            h('input', { style: inputStyle, type: 'file', accept: '.json', onChange: open })),
          !draft.correction && button('選択中の訂正を取り込む', select, { onMouseDown: e => e.preventDefault() }),
          ...Object.entries(fields).map(([key, [label, , rows, hint]]) =>
            h('label', { key }, label, h(rows === 1 ? 'input' : 'textarea', {
              style: inputStyle, rows, value: draft[key], placeholder: hint,
              autoComplete: 'off', spellCheck: false,
              onChange: e => change({ ...draft, [key]: e.target.value }),
            }))),
          button('保存内容を確認', preview)),
      h('div', { role: 'status' }, notice),
      button('取り消して欄を消す', () => change(empty())))
    }

    function Body({ sessionId, useTabInfo }) {
      const { tab } = useTabInfo()
      return h(Editor, { key: JSON.stringify([sessionId, tab.id]), visible: tab.visible, signal: tab.signal })
    }

    return { inject: [], apply(ctx) {
      ctx.inject(['slots', 'sidebarRightTabs'], scope => {
        scope.effect(() => scope.slots.inject(slot, () =>
          scope.slots.register({ name: slot, key: id }, Body)), 'correction-drafts: editor')
        scope.effect(() => scope.sidebarRightTabs.register({
          id, kind: 'tobkiri-correction-drafts', title, keepMounted: true,
          guide: [{ id: 'open', order: 710, title, description: () => '訂正を選び、まだ適用されない草稿にします。' }],
        }), 'correction-drafts: tab')
      })
    } }
  } })
})()
