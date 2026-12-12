import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import css from './memory.css'

const plugin = 'tobkiri-local-memory'
const errors = {
  duplicate: '同じ名前のグループがあります。',
  full: '上限に達しました。不要な記録や空のグループを削除してください。',
  invalid: '名前や本文の長さ・使用できない文字を確認してください。',
  nonempty: '空のグループだけを削除できます。',
}

async function saveJson(fileActions, data) {
  const blob = new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  try {
    const result = await fileActions.save({
      name: 'local-memory.json', mediaType: blob.type, url, read: async () => blob,
    }, fileActions.canSaveAs ? 'saveAs' : 'download')
    if (result.status === 'saved') return 'JSON を保存しました。'
    if (result.status === 'requested') return 'JSON のダウンロードを要求しました。'
    return '書き出しを中止しました。'
  } finally {
    URL.revokeObjectURL(url)
  }
}

function Memory({ fileActions }) {
  const [info, setInfo] = useState()
  const [selection, setSelection] = useState()
  const [query, setQuery] = useState('')
  const [name, setName] = useState('')
  const [form, setForm] = useState()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const active = useRef(null)
  const channel = useRef(null)
  const group = selection?.group
  const snapshot = group && { group: group.id, version: group.version }

  function reset() {
    setForm(undefined)
    setSelection(undefined)
    setQuery('')
    setName('')
  }

  async function run(operation) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setMessage('')
    const { op } = operation
    try {
      const response = await fetch('/tobkiri/local-memory', {
        method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(op === 'status' ? operation : { epoch: info.epoch, ...operation }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      })
      const result = await response.json()
      controller.signal.throwIfAborted()
      if (result.error === 'stale' || response.status === 403) {
        reset()
        setInfo(undefined)
        return setMessage('保存範囲か設定が変わりました。再読み込みしてください。')
      }
      if (result.error === 'conflict') {
        setSelection(result.current)
        setQuery('')
        const latest = result.current.rows.find(row => row.id === form?.id)
        if (op === 'edit' && latest) {
          setForm({ ...form, saved: latest.text })
          return setMessage('保存が競合しました。保存版と入力内容を確認してください。')
        }
        if (op === 'add' && result.current.rows.some(row => row.text === form.text)) {
          setForm(undefined)
          return setMessage('同じ本文がすでに保存されています。重複して追加していません。')
        }
        if (op !== 'add') setForm(undefined)
        return setMessage('グループが変更されました。最新の内容を確認し、もう一度操作してください。')
      }
      if (!response.ok) {
        if (errors[result.error]) return setMessage(errors[result.error])
        throw Error('Unavailable')
      }
      if (op === 'export') {
        if (result.format !== 'tobkiri-local-memory/1' || result.name !== group.name ||
          result.records?.length !== selection.total) throw Error('Invalid export')
        setForm(undefined)
        return setMessage(await saveJson(fileActions, result))
      }
      reset()
      if (result.group) {
        setSelection(result)
        setQuery(result.query)
      } else setInfo(result)
      if (op === 'edit' || op === 'add') setMessage('保存しました。')
      if (op === 'delete' || op === 'remove') setMessage('削除しました。')
      // Never put a group name or any record in cross-tab notifications.
      if (op !== 'status' && op !== 'search') channel.current?.postMessage(op)
    } catch {
      if (!controller.signal.aborted) setMessage('処理結果を確認できません。保存先を確認してから再試行してください。')
    } finally {
      if (active.current === controller) {
        active.current = null
        setBusy(false)
      }
    }
  }

  useLayoutEffect(() => {
    if (typeof BroadcastChannel === 'function') channel.current = new BroadcastChannel(plugin)
    void run({ op: 'status' })
    return () => {
      active.current?.abort()
      active.current = null
      channel.current?.close()
    }
  }, [])

  useEffect(() => {
    // Refresh explicitly selected results, not a hidden snapshot of every group.
    // Do not replace an in-progress edit; the host will check its version.
    function refresh(event) {
      if (event.data === 'disable' || event.data === 'enable') {
        active.current?.abort()
        active.current = null
        reset()
        setInfo(undefined)
        return void run({ op: 'status' })
      }
      if (form || busy || name || (group && query !== selection.query)) return
      if (group) void run({ op: 'search', group: group.id, query: selection.query })
      else if (info) void run({ op: 'status' })
    }
    window.addEventListener('focus', refresh)
    const bus = channel.current
    bus?.addEventListener('message', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      bus?.removeEventListener('message', refresh)
    }
  })

  function show(next) { setForm(next); setMessage('') }
  const cancel = <button type="button" onClick={() => show(undefined)}>キャンセル</button>
  const record = form?.id && selection.rows.find(row => row.id === form.id)
  return <section className="tklm" spellCheck={false} aria-label="ローカルメモリ">
    <header><strong>ローカルメモリ</strong>
      {info && <span className="tklm-badge">{info.enabled ? '有効' : 'オフ'}</span>}
    </header>
    {info && <small>この端末 ・ プロファイル <bdi>{info.profile}</bdi></small>}
    <div role="status" aria-live="polite">{busy ? '処理中…' : message}</div>
    <fieldset disabled={busy}>
      {!info ? !busy && <button onClick={() => run({ op: 'status' })}>再読み込み</button>
        : !info.enabled ? <>
          <p>自分で入力して保存した記録だけを、選んだグループごとに管理します。</p>
          <p>会話やファイルは収集しません。モデルや外部サービスへは送りません。</p>
          <small>端末内に平文で保存します。機密情報は記録しないでください。</small>
          <button className="tklm-primary" onClick={() => run({ op: 'enable' })}>このプロファイルで有効にする</button>
        </> : !group ? <>
          <strong>保存グループを選択</strong>
          <small>会話とは別に管理します。選んだグループだけを開きます。</small>
          {info.groups.map(row => <button key={row.id} className="tklm-group"
            onClick={() => run({ op: 'search', group: row.id, query: '' })}><bdi>{row.name}</bdi></button>)}
          <form onSubmit={e => { e.preventDefault(); void run({ op: 'create', name }) }}>
            <label>新しいグループ名<input maxLength={40} autoComplete="off" value={name}
              onChange={e => setName(e.target.value)} placeholder="例：研究ノート" /></label>
            <button className="tklm-primary" disabled={!name.trim() || info.groups.length >= 32}>作成して開く</button>
          </form>
          <small>オフにしても保存した記録は残ります。削除は各グループから行えます。</small>
          <button onClick={() => run({ op: 'disable' })}>オフにする</button>
        </> : <>
          <div className="tklm-line"><strong><bdi>{group.name}</bdi></strong>
            {!form && <button onClick={() => run({ op: 'status' })}>グループ一覧</button>}
          </div>
          {!form ? <>
            <form className="tklm-line" onSubmit={e => { e.preventDefault(); void run({ op: 'search', group: group.id, query }) }}>
              <input value={query} maxLength={128} autoComplete="off" aria-label="グループ内を検索"
                placeholder="本文を検索" onChange={e => setQuery(e.target.value)} />
              <button>検索</button>
            </form>
            <div className="tklm-line">
              <small>{selection.rows.length} / {selection.total} 件</small>
              {selection.query && <button onClick={() => run({ op: 'search', group: group.id, query: '' })}>検索を解除</button>}
              <button className="tklm-primary" disabled={selection.total >= 128}
                onClick={() => show({ op: 'add', text: '' })}>記録を追加</button>
            </div>
            {selection.rows.map(row => <article key={row.id}>
              <p><bdi>{row.text}</bdi></p>
              <div className="tklm-line"><small>{new Date(row.updated).toLocaleString('ja-JP')}</small>
                <button onClick={() => show({ op: 'edit', id: row.id, text: row.text })}>編集</button>
                <button onClick={() => show({ op: 'delete', id: row.id })}>削除</button>
              </div>
            </article>)}
            {selection.total
              ? <button onClick={() => show({ op: 'export' })}>JSON 書き出し</button>
              : <button onClick={() => show({ op: 'remove' })}>空のグループを削除</button>}
          </> : form.op === 'add' || form.op === 'edit' ? <>
            <label>記録の本文<textarea autoFocus autoComplete="off" spellCheck={false} rows={7} maxLength={4096}
              value={form.text} onChange={e => setForm({ ...form, text: e.target.value })} /></label>
            <small>{form.text.length} / 4096 ・ 未保存の入力は画面を閉じると消えます。</small>
            {form.saved && <article><strong>保存版</strong><p><bdi>{form.saved}</bdi></p></article>}
            <div className="tklm-line">{cancel}
              <button className="tklm-primary" disabled={!form.text.trim() || form.text === record?.text}
                onClick={() => run({ op: form.op, ...snapshot, id: form.id, text: form.text })}>
                {form.saved ? '自分の入力で更新' : '保存'}</button>
            </div>
          </> : form.op === 'export' ? <>
            <p>検索条件にかかわらず、「<bdi>{group.name}</bdi>」の全 {selection.total} 件を平文の JSON に保存します。</p>
            <small>書き出したコピーはここで記録を削除しても残ります。</small>
            <div className="tklm-line">{cancel}
              <button className="tklm-primary" onClick={() => run({ op: 'export', ...snapshot })}>JSON を保存</button>
            </div>
          </> : <>
            <p>{record ? 'この記録を削除しますか？' : '空のグループを削除しますか？'} 元に戻せません。</p>
            {record && <article><p><bdi>{record.text}</bdi></p></article>}
            <div className="tklm-line">{cancel}
              <button className="tklm-danger" onClick={() => run({ op: form.op, ...snapshot, id: form.id })}>削除を確定</button>
            </div>
          </>}
        </>}
    </fieldset>
  </section>
}

export const inject = []
export function apply(ctx) {
  ctx.inject(['connection', 'sidebarRightTabs', 'slots', 'fileActions'], scope => {
    if (!scope.connection.isLoopback) return
    const generation = scope.connection.generation
    function Body({ sessionId, useTabInfo }) {
      const { tab } = useTabInfo()
      const connected = useSyncExternalStore(generation.subscribe, generation.getSnapshot)
      if (!connected || !tab.visible) return null
      return <Memory key={sessionId + ':' + connected.id} fileActions={scope.fileActions} />
    }
    scope.effect(() => {
      const style = document.createElement('style')
      style.textContent = css
      document.head.append(style)
      return () => style.remove()
    }, plugin + '.style')
    scope.effect(() => scope.sidebarRightTabs.register({
      id: plugin, kind: plugin, title: () => 'ローカルメモリ',
      guide: [{ id: 'memory', order: 34, title: () => 'ローカルメモリ', description: () => '自分で保存した記録を管理する' }],
    }), plugin + '.type')
    const name = 'sidebar.right.pane.tab'
    scope.effect(() => scope.slots.inject(name, () =>
      scope.slots.register({ name, key: plugin }, Body)), plugin + '.body')
  })
}
