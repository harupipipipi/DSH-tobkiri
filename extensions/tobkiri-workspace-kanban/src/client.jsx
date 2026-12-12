import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import css from './kanban.css'

const plugin = 'tobkiri-workspace-kanban'
const priority = { low: '低', normal: '通常', high: '高' }
const errors = {
  WORKSPACE: '所属するワークスペースを確認できません。会話と登録先を確認してください。',
  DENIED: '会話の権限を確認できません。もう一度読み込んでください。',
  CONFLICT: '別の画面かエージェントが先に更新しました。上書きせず、最新版を確認してください。',
  COLUMN: '指定の列が見つかりません。', CARD: '指定のカードが見つかりません。',
  DEPENDENCY: '依存関係が循環するか、存在しないカードが含まれています。',
  DUPLICATE: '同じ名前の列があります。', LINK: '同じワークスペースの会話だけを選べます。',
  LIMIT: '列・カード・チェック項目またはボードの容量が上限です。',
  INVALID: '入力した内容、文字数、期日を確認してください。',
  REFERENCED: 'ほかのカードが参照中です。先に依存・阻害のリンクを外してください。',
}

function CardEditor({ model, draft, change, send, cancel, locked }) {
  const { board } = model
  const original = board.cards.find(c => c.id === draft.id)
  const others = board.cards.filter(c => c !== original)
  const patch = value => change({ ...draft, ...value })
  const items = draft.checklist
  function item(index, value) {
    patch({ checklist: items.map((row, i) => i === index ? { ...row, ...value } : row) })
  }
  function save(event) {
    event.preventDefault()
    const command = original ? { op: 'edit', cardId: original.id } : { op: 'add', columnId: draft.columnId }
    for (const key of ['title', 'priority', 'due', 'checklist', 'dependsOn', 'blockedBy', 'blockReason', 'sessionLink']) {
      if (JSON.stringify(draft[key]) !== JSON.stringify(original?.[key])) command[key] = draft[key]
    }
    if (original?.unavailableLink && !draft.unavailableLink) command.sessionLink = draft.sessionLink
    send(command)
  }
  const disabled = locked || !draft.title.trim() || items.some(row => !row.text.trim()) ||
    (original && JSON.stringify(draft) === JSON.stringify(original))
  return <form onSubmit={save} className="tkk-form">
    <strong>{original ? 'カードを編集' : 'カードを追加'} ・ {board.columns.find(c => c.id === draft.columnId).name}</strong>
    <label>カード名<input autoFocus required maxLength={160} autoComplete="off"
      value={draft.title} onChange={e => patch({ title: e.target.value })} /></label>
    <div className="tkk-row">
      <label>優先度<select aria-label="優先度" value={draft.priority} onChange={e => patch({ priority: e.target.value })}>
        {Object.entries(priority).map(([value, title]) => <option key={value} value={value}>{title}</option>)}
      </select></label>
      <label>期日<input type="date" min="1000-01-01" max="9999-12-31" value={draft.due}
        onChange={e => patch({ due: e.target.value })} /></label>
    </div>
    <label>参照する会話<select aria-label="参照する会話" value={draft.unavailableLink ? '!' : draft.sessionLink}
      onChange={e => patch({ sessionLink: e.target.value, unavailableLink: false })}>
      {draft.unavailableLink && <option disabled value="!">以前の参照は現在利用できません</option>}
      <option value="">リンクなし</option>
      {model.members.map((id, i) => <option key={id} value={id}>{i === 0 ? 'この会話：' : ''}{id}</option>)}
      {draft.sessionLink && !model.members.includes(draft.sessionLink) &&
        <option value={draft.sessionLink}>{draft.sessionLink}</option>}
    </select></label>
    <small>参照のみです。会話の開始・担当の割り当て・権限付与は行いません。</small>
    <div className="tkk-row"><strong>チェックリスト</strong>
      <button type="button" disabled={items.length >= 24}
        onClick={() => patch({ checklist: [...items, { text: '', done: false }] })}>項目を追加</button></div>
    {items.map((row, i) => <div className="tkk-row" key={i}>
      <input type="checkbox" aria-label={'完了 ' + (i + 1)} checked={row.done}
        onChange={e => item(i, { done: e.target.checked })} />
      <input aria-label={'項目 ' + (i + 1)} required maxLength={120} value={row.text}
        onChange={e => item(i, { text: e.target.value })} />
      <button type="button" onClick={() => patch({ checklist: items.filter((_, index) => index !== i) })}>外す</button>
    </div>)}
    <label>ブロック理由<input value={draft.blockReason} maxLength={320} placeholder="空欄で解除"
      onChange={e => patch({ blockReason: e.target.value })} /></label>
    {others.length > 0 && ['dependsOn', 'blockedBy'].map(key => <div key={key}>
      <strong>{key === 'dependsOn' ? '依存先' : 'ブロック元'}</strong>
      {others.map(card => <label key={card.id} className="tkk-check">
        <input type="checkbox" checked={draft[key].includes(card.id)}
          onChange={e => patch({ [key]: e.target.checked ? [...draft[key], card.id] : draft[key].filter(id => id !== card.id) })} />
        <bdi>{card.title}</bdi> <small>#{card.id.slice(0, 6)}</small></label>)}
    </div>)}
    <div className="tkk-row">{cancel}<button disabled={disabled} className="tkk-primary">カードを保存</button></div>
  </form>
}

function Card({ card, board, send, open }) {
  const related = ids => ids.map(id => board.cards.find(c => c.id === id))
  const waits = related(card.blockedBy).some(c => !c.done) || !!card.blockReason
  return <article aria-label={card.title}>
    <div className="tkk-row"><small>#{card.id.slice(0, 6)}</small>
      <small className={card.priority === 'high' ? 'tkk-hot' : ''}>優先度：{priority[card.priority]}</small></div>
    <strong><bdi>{card.title}</bdi></strong>
    {card.due && <small>期日：{card.due}</small>}
    {card.checklist.map((row, i) => <span key={i}>{row.done ? '✓ ' : '○ '}<bdi>{row.text}</bdi></span>)}
    {card.sessionLink && <small>会話：<bdi>{card.sessionLink}</bdi></small>}
    {card.unavailableLink && <small>リンク先は現在利用できません</small>}
    {waits && <span className="tkk-hot">ブロック中 {card.blockReason}</span>}
    {['dependsOn', 'blockedBy'].map(key => related(card[key]).map(link =>
      <small key={key + link.id}>{key === 'dependsOn' ? '依存' : 'ブロック元'}：{link.done ? '✓ ' : ''}<bdi>{link.title}</bdi></small>))}
    <select aria-label="移動先" value={card.columnId}
      onChange={e => send({ op: 'move', cardId: card.id, columnId: e.target.value })}>
      {board.columns.map(c => <option key={c.id} value={c.id}>{c.name}{c.done ? ' · 完了列' : ''}</option>)}
    </select>
    <div className="tkk-row"><button onClick={() => open('card', card)}>編集</button>
      <button onClick={() => open('delete', card)}>削除</button></div>
  </article>
}

function Board({ sessionId }) {
  const [model, setModel] = useState()
  const [dialog, setDialog] = useState('')
  const [draft, change] = useState()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = useRef()
  const lanes = useRef()
  const pendingColumn = useRef()
  function reveal(index) {
    const lane = lanes.current?.children[index]
    lane?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }
  const board = model?.board
  const locked = error === 'CONFLICT'
  const permission = model?.permission
  const allowed = permission?.until > Date.now()
  function open(kind, data) {
    setDialog(kind)
    change(data)
    setError('')
  }
  async function send(input) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setError('')
    try {
      const operation = input.op === 'read' || input.op === 'revoke' ? input :
        { ...input, boardId: board.id, version: board.version }
      const response = await fetch('/tobkiri/workspace-kanban', {
        method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, input: operation }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      })
      const result = await response.json()
      controller.signal.throwIfAborted()
      if (!response.ok) {
        if (response.status === 403) { setModel(undefined); open('') }
        return setError(result.error ?? 'DENIED')
      }
      pendingColumn.current = input.op === 'columnAdd' ? result.board.columns.at(-1).id :
        input.columnId ?? draft?.columnId
      setModel(result)
      open('')
    } catch {
      if (!controller.signal.aborted) setError('STORAGE')
    } finally {
      if (active.current === controller) { active.current = null; setBusy(false) }
    }
  }
  useLayoutEffect(() => {
    void send({ op: 'read' })
    return () => { active.current?.abort(); active.current = null }
  }, [])
  useLayoutEffect(() => {
    if (!board || dialog || !pendingColumn.current) return
    reveal(board.columns.findIndex(c => c.id === pendingColumn.current))
    pendingColumn.current = undefined
  }, [board, dialog])
  useEffect(() => {
    if (!allowed || dialog) return
    const timer = setTimeout(() => send({ op: 'read' }), Math.max(100, permission.until - Date.now()))
    return () => clearTimeout(timer)
  }, [permission, dialog, allowed])

  const cancel = <button type="button" onClick={() => open('')}>キャンセル</button>
  return <section className="tkk" aria-label="ワークスペースKanban" spellCheck={false}>
    <div className="tkk-row"><strong>{model?.workspace || 'Kanban'}</strong>
      {board && <small>#{board.workspaceId.slice(0, 8)} · 版 {board.version}</small>}
      <button disabled={busy || (!!dialog && !locked)} onClick={() => send({ op: 'read' })}>
        {locked && dialog ? '入力を破棄して最新版を表示' : '再読み込み'}</button>
    </div>
    {error && <p role="alert">{errors[error] ?? '結果を確認できません。保存先を確認して再試行してください。'}</p>}
    {busy && <small role="status">処理中…</small>}
    {board && <fieldset disabled={busy}>
      {!dialog ? <>
        <div className="tkk-row">
          <button className="tkk-primary" onClick={() => open('column', { name: '', done: false })}>列を追加</button>
          <select aria-label="列を表示" value="" onChange={e => reveal(Number(e.target.value))}>
            <option value="" disabled>{board.columns.length} 列から選択</option>
            {board.columns.map((c, i) => <option key={c.id} value={i}>{c.name}</option>)}
          </select>
          <small>完了 {board.cards.filter(c => c.done).length} / {board.cards.length}</small>
          {permission ? allowed
            ? <button onClick={() => send({ op: 'revoke' })}>許可を取り消す</button>
            : <button onClick={() => open('grant')}>エージェントの許可</button>
            : <small>この会話のエージェントは利用不可</small>}
        </div>
        <small>{allowed ? 'この会話に読み書きを許可中 · ' + new Date(permission.until).toLocaleTimeString('ja-JP') + ' まで' :
          '同じワークスペースの会話で共有。ほかの画面での変更は再読み込みで反映します。'}</small>
        <div ref={lanes} className="tkk-lanes">{board.columns.map((column, i) => {
          const cards = board.cards.filter(c => c.columnId === column.id)
          const move = delta => send({ op: 'columnMove', columnId: column.id, position: i + delta })
          return <section className="tkk-lane" key={column.id} aria-label={column.name}>
            <div className="tkk-row"><strong><bdi>{column.name}</bdi> · {cards.length}</strong>
              {column.done && <small>✓ 完了列</small>}</div>
            <div className="tkk-row">
              <button disabled={!i} aria-label="左へ" onClick={() => move(-1)}>←</button>
              <button disabled={i === board.columns.length - 1} aria-label="右へ" onClick={() => move(1)}>→</button>
              <button onClick={() => open('column', column)}>列の設定</button>
            </div>
            {cards.map(card => <Card key={card.id} card={card} board={board} open={open} send={send} />)}
            <button onClick={() => open('card', { columnId: column.id, title: '', priority: 'normal',
              due: '', checklist: [], blockReason: '', dependsOn: [], blockedBy: [], sessionLink: '' })}>カードを追加</button>
          </section>
        })}</div>
      </> : dialog === 'card' ? <CardEditor {...{ model, draft, change, send, cancel, locked }} />
        : dialog === 'column' ? <form className="tkk-form" onSubmit={e => {
          e.preventDefault()
          send({ op: draft.id ? 'columnEdit' : 'columnAdd', columnId: draft.id, name: draft.name, done: draft.done })
        }}>
          <label>列名<input required autoFocus autoComplete="off" maxLength={48}
            value={draft.name} onChange={e => change({ ...draft, name: e.target.value })} /></label>
          <label className="tkk-check"><input type="checkbox" checked={draft.done}
            onChange={e => change({ ...draft, done: e.target.checked })} />この列のカードを完了とみなす</label>
          <div className="tkk-row">{cancel}<button className="tkk-primary" disabled={!draft.name.trim() || locked}>列を保存</button></div>
        </form> : dialog === 'delete' ? <>
          <p>「<bdi>{draft.title}</bdi>」を削除しますか？ 元に戻せません。</p>
          <div className="tkk-row">{cancel}<button disabled={locked} onClick={() => send({ op: 'delete', cardId: draft.id })}>削除を確定</button></div>
        </> : <>
          <p>この会話（<bdi>{sessionId}</bdi>）のエージェントに限り、15 分間このボードの全件を読んで変更・削除できるようにします。</p>
          <p>ツールを使うと、ボードの内容がモデル入力や会話履歴に入ります。許可だけでは作業を始めません。</p>
          <div className="tkk-row">{cancel}<button disabled={locked}
            onClick={() => send({ op: 'grant', nonce: permission.nonce })}>15 分間許可する</button></div>
        </>}
    </fieldset>}
  </section>
}

export const inject = []
export function apply(ctx) {
  ctx.inject(['connection', 'sidebarRightTabs', 'slots'], scope => {
    if (!scope.connection.isLoopback) return
    const generation = scope.connection.generation
    function Body({ sessionId, useTabInfo }) {
      const { tab } = useTabInfo()
      const connected = useSyncExternalStore(generation.subscribe, generation.getSnapshot)
      return connected && tab.visible ? <Board sessionId={sessionId} key={sessionId + ':' + connected.id} /> : null
    }
    scope.effect(() => {
      const style = document.createElement('style')
      style.textContent = css
      document.head.append(style)
      return () => style.remove()
    }, plugin + '.style')
    scope.effect(() => scope.sidebarRightTabs.register({
      id: plugin, kind: plugin, title: () => 'Kanban',
      guide: [{ id: 'board', order: 38, title: () => 'Kanban', description: () => 'ワークスペースの共有ボード' }],
    }), plugin + '.type')
    const name = 'sidebar.right.pane.tab'
    scope.effect(() => scope.slots.inject(name, () =>
      scope.slots.register({ name, key: plugin }, Body)), plugin + '.body')
  })
}
