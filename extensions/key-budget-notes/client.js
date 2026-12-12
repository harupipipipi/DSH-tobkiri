// DSH's web module loader supplies React. No credential editor, browser storage,
// external requests or direct access to the Models page's DOM are needed.
window.__ModuleLoader__.load({
  id: 'dsh-tobkiri-key-budget-notes',
  factory(require) {
    const { createElement: h, useEffect, useRef, useState } = require('react')
    const ns = 'tobkiri-key-budget-notes'
    const validRef = ref => typeof ref === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(ref) && !/oauth/i.test(ref)
    const saved = info => info?.configured === true && info.source === 'file'
    const rowStyle = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }

    const border = '1px solid var(--dsw-alias-border-l3, #8885)'
    const secondary = 'var(--dsw-alias-label-secondary, inherit)'
    function Button({ children, ...props }) {
      const primary = props.type === 'submit'
      return h('button', { ...props, style: {
        border: primary ? 'none' : border, borderRadius: 'var(--dsw-radius-md, 8px)',
        padding: '6px 12px', font: 'inherit', fontSize: '13px',
        background: primary ? 'var(--dsw-alias-button-primary-fill, #2759c8)' : 'transparent',
        color: primary ? 'var(--dsw-alias-label-primary-foreground, white)' : 'inherit',
        cursor: props.disabled ? 'default' : 'pointer', opacity: props.disabled ? 0.55 : 1,
      } }, children)
    }

    function value(response) {
      if (!response.ok) throw new Error('Unavailable')
      return response.value
    }

    async function snapshot(remote) {
      const [settings, directory] = await Promise.all([
        remote.settings.describe().then(value),
        remote.llm.listConfigurableProviders().then(value),
      ])
      const views = new Map(settings.namespaces.map(view => [view.ns, view]))
      const notes = views.get(ns)
      if (!Array.isArray(notes?.value.notes) || !Number.isSafeInteger(notes.revision)) throw new Error('Unavailable')
      const entries = notes.value.notes
      const indices = new Map(entries.map(({ ref }, index) => [ref, index]))
      if (indices.size !== entries.length) throw new Error('Ambiguous reference')

      // Use exactly the profile reference named by the Models directory.
      // Route aliases sharing one key get one editor, not competing records.
      const groups = new Map()
      for (const provider of directory) {
        if (provider.provider === 'deepseek-account') continue
        let profile = views.get(provider.settingsNs)?.value
        for (const part of provider.settingsPath) {
          profile = profile && Object.hasOwn(profile, part) ? profile[part] : undefined
        }
        const ref = profile?.apiKeyEnv
        if (!validRef(ref)) continue
        if (!groups.has(ref)) groups.set(ref, new Set())
        groups.get(ref).add(provider.displayName || provider.provider)
      }

      const rows = []
      const refs = [...groups.keys()]
      for (let start = 0; start < refs.length; start += 64) {
        const batch = refs.slice(start, start + 64)
        const info = value(await remote.credentials.describe(batch))
        for (const ref of batch) {
          if (!Object.hasOwn(info, ref)) throw new Error('Missing credential metadata')
          if (!saved(info[ref])) continue
          const index = indices.get(ref)
          const entry = entries[index]
          rows.push({
            ref, index, label: [...groups.get(ref)].join(' / '),
            budget: entry?.monthly_budget_usd, limit: entry?.monthly_request_limit,
          })
        }
      }
      return { rows, count: entries.length, revision: notes.revision, writable: settings.writable === true }
    }

    function parse(ref, budget, limit) {
      const note = { ref }
      if (budget !== '') {
        if (!/^(0|[1-9]\d{0,8})(\.\d{1,2})?$/.test(budget) || Number(budget) <= 0) return
        note.monthly_budget_usd = Number(budget)
      }
      if (limit !== '') {
        if (!/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(Number(limit))) return
        note.monthly_request_limit = Number(limit)
      }
      return note
    }

    function Editor({ row, save, cancel, busy }) {
      const [budget, setBudget] = useState(row.budget?.toFixed(2) ?? '')
      const [limit, setLimit] = useState(row.limit?.toString() ?? '')
      const [invalid, setInvalid] = useState(false)
      const submit = event => {
        event.preventDefault()
        const note = parse(row.ref, budget, limit)
        setInvalid(!note)
        if (note) void save(row, budget || limit ? note : null)
      }
      const field = (label, inputMode, text, change) => h('label', {
        style: { display: 'grid', gap: '0.25rem' },
      }, label, h('input', {
        type: 'text', inputMode, autoComplete: 'off', value: text, disabled: busy,
        onChange: event => { setInvalid(false); change(event.target.value) },
        style: {
          width: '10rem', maxWidth: '100%', boxSizing: 'border-box', border,
          background: 'transparent', color: 'inherit', borderRadius: '8px', font: 'inherit', padding: '7px 10px',
        },
      }))
      return h('form', { onSubmit: submit, style: { marginTop: '12px' } },
        h('div', { style: { ...rowStyle, alignItems: 'end', marginBottom: '6px' } },
          field('月額予算（USD）', 'decimal', budget, setBudget),
          field('月間リクエスト数（件）', 'numeric', limit, setLimit),
          h(Button, { type: 'submit', disabled: busy }, '保存'),
          h(Button, { type: 'button', onClick: cancel, disabled: busy }, 'キャンセル')),
        h('small', null, '空欄にした項目は解除されます。'),
        invalid && h('p', { role: 'alert' }, '予算は 0.01～999999999.99 USD（小数2桁まで）、件数は正の整数で入力してください。'))
    }

    function panel(scope) {
      const { remote } = scope
      return function Notes({ useRemoteAccess }) {
        const mayWrite = useRemoteAccess('settings/mutate')
        const generation = useRef(0)
        const [view, setView] = useState(null)
        const [editing, edit] = useState(null)
        const [busy, setBusy] = useState(false)
        const [notice, report] = useState('')

        async function load(message = '') {
          const token = ++generation.current
          setView(null)
          edit(null)
          setBusy(false)
          report(message)
          try {
            const next = await snapshot(remote)
            if (token === generation.current) setView(next)
          } catch {
            if (token === generation.current) report('保存済みキーの情報を確認できませんでした。')
          }
        }

        useEffect(() => {
          const refresh = () => void load()
          const stop = [
            remote.$on('settings/document-updated', refresh),
            remote.$on('credentials/reference-updated', refresh),
            remote.$on('llm/adapters-updated', refresh),
            scope.on('connection/reset', refresh),
          ]
          refresh()
          return () => { generation.current++; stop.forEach(dispose => dispose()) }
        }, [])

        async function save(row, note) {
          if (busy || !mayWrite || !view?.writable) return
          if (!note && row.index === undefined) { edit(null); return }
          const token = generation.current
          setBusy(true)
          report('')
          try {
            // Recheck both the current credential association and the notes
            // revision before crossing the one write boundary.
            const current = await snapshot(remote)
            if (token !== generation.current) return
            const match = current.rows.find(item => item.ref === row.ref)
            if (!current.writable || current.revision !== view.revision || !match || match.index !== row.index) {
              return void load('設定が変わりました。内容をご確認ください。')
            }
            const path = ['notes', String(row.index ?? current.count)]
            const op = note ? { op: 'set', path, value: note } : { op: 'unset', path }
            const result = await remote.settings.mutate(ns, [op], view.revision)
            if (token !== generation.current) return
            if (!result.ok && result.error.code === 'settings/conflict') {
              return void load('設定が変わりました。内容をご確認ください。')
            }
            if (!result.ok) throw new Error('Write refused')
            void load(note ? 'メモを保存しました。' : 'メモを解除しました。')
          } catch {
            if (token === generation.current) {
              setBusy(false)
              report('保存を確認できませんでした。再読込して確認してください。')
            }
          }
        }

        const writable = mayWrite && view?.writable
        const badge = text => h('span', {
          style: {
            borderRadius: '6px', padding: '3px 8px', fontSize: '13px', fontVariantNumeric: 'tabular-nums',
            background: 'var(--dsw-alias-bg-module-platform, #8882)', color: secondary,
          },
        }, text)
        return h('section', { 'aria-label': 'APIキーの月間メモ', style: { display: 'grid', gap: '10px', fontSize: '14px' } },
          h('div', { style: rowStyle },
            h('strong', { style: { marginRight: 'auto', fontSize: '16px', fontWeight: 500 } }, 'APIキーの月間メモ'),
            h(Button, { type: 'button', disabled: busy, onClick: () => void load() }, '再読込')),
          h('p', { style: { margin: 0, color: secondary, lineHeight: 1.6 } }, '利用量・残額は未計測です。請求額の確定やリクエストの停止は行いません。'),
          notice && h('p', { role: 'status' }, notice),
          view && !writable && h('p', null, '読み取り専用です。'),
          view?.rows.length === 0 && h('p', null, '対象の保存済みAPIキーはありません。'),
          view?.rows.map(row => h('div', {
            key: row.ref, style: {
              border: '1px solid var(--dsw-alias-settings-card-stroke, #8885)', padding: '12px 14px',
              background: 'var(--dsw-alias-settings-card-fill, transparent)', borderRadius: 'var(--dsw-radius-xl, 12px)',
            },
          },
          h('div', { style: rowStyle },
            h('strong', { style: { overflowWrap: 'anywhere' } }, row.label),
            row.budget !== undefined && badge('$' + row.budget.toFixed(2) + ' / 月'),
            row.limit !== undefined && badge(row.limit.toLocaleString('ja-JP') + ' 件 / 月'),
            row.index === undefined && h('span', { style: { color: secondary } }, '未設定'),
            h('span', { style: { marginLeft: 'auto' } }),
            writable && !editing && h(Button, {
              type: 'button', disabled: busy, onClick: () => { report(''); edit(row.ref) },
            }, row.index === undefined ? 'メモを追加' : '編集'),
            writable && !editing && row.index !== undefined && h(Button, {
              type: 'button', disabled: busy, onClick: () => void save(row, null),
            }, 'メモを解除')),
          writable && editing === row.ref && h(Editor, { row, save, cancel: () => edit(null), busy }))))
      }
    }

    function apply(ctx) {
      ctx.inject(['slots', 'remote', 'remote.credentials', 'remote.llm', 'remote.settings', 'remoteAccess'], scope => {
        const guard = (action, work) => scope.remoteAccess.whenAccess(action, work)
        guard('settings/describe', () => guard('credentials/describe', () =>
          guard('llm/listConfigurableProviders', () => scope.slots.inject('settings.models.footer', () =>
            scope.slots.register({ name: 'settings.models.footer', id: ns, order: 10 }, panel(scope))))))
      })
    }

    return { inject: [], apply }
  },
})
