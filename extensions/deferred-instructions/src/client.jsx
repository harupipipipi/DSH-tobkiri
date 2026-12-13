import React, { useLayoutEffect, useRef, useState } from 'react'

const plugin = 'tobkiri-deferred-instructions'
const title = () => '保留した指示'
const labels = { pending: '保留中', later: '先送り', separate: '別作業のメモ', staged: '旧版：配置記録あり', reserved: '旧版：反映未確認' }
const css = `
.tqi{height:100%;min-width:0;box-sizing:border-box;overflow:auto;padding:14px;font-size:14px;line-height:1.55;overflow-wrap:anywhere}
.tqi p{margin:.45rem 0}.tqi small{display:block;opacity:.78}
.tqi section,.tqi article{border:1px solid #8191a750;border-radius:12px;padding:12px;margin:12px 0}
.tqi article[data-phase=reserved]{border-color:#da892c}
.tqi label{display:block;margin:8px 0}
.tqi :is(input,textarea,select){background:transparent;color:inherit;border:1px solid #8191a788;border-radius:7px;display:block;box-sizing:border-box;width:100%;font:inherit;padding:7px}
.tqi button{border:1px solid #8191a766;border-radius:8px;background:transparent;color:inherit;cursor:pointer;padding:6px 10px;margin:5px 6px 0 0;font:inherit;font-size:13px}
.tqi button:disabled{opacity:.5;cursor:default}.tqi button.primary{background:#1d58a0;color:white}
.tqi pre{white-space:pre-wrap;font:inherit;background:#8191a714;padding:9px;border-radius:8px}
.tqi [role=status]:not(:empty){padding:8px;background:#f6ab271c;border-radius:7px;margin-top:10px}`

async function post(body) {
  const response = await fetch('api/tobkiri-checkpoint/queue', {
    mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    method: 'POST', headers: { 'content-type': 'application/json', 'x-tobkiri-checkpoint': 'selection-2' },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw Error((await response.json()).error)
  return response.json()
}

// Inspect only the session. A different tab may have a newer saved draft
// even if the current tab's composer looks empty.
function target(ctx, sessionId) {
  const binding = ctx.sessions.binding(sessionId)
  const row = ctx.sessions.list.getSnapshot().byId[sessionId]
  if (!binding || !row?.retainedBy?.mainView || row.running) return
  const session = binding.session.getSnapshot()
  if (session.running || session.removed || session.subagent || session.openState !== 'open'
    || session.pendingSubmissions.length || session.awaitingFirstTurn) return
  return { binding, title: row.title, updatedAt: row.updatedAt }
}

function Panel({ ctx, sessionId, signal }) {
  const [store, setStore] = useState()
  const [edit, setEdit] = useState()
  const [cards, setCards] = useState()
  const [review, setReview] = useState()
  const [busy, setBusy] = useState(false)
  const [notice, tell] = useState('')
  const gate = useRef({})
  const preview = useRef(null)
  useLayoutEffect(() => () => { gate.current = {} }, [])
  const live = active => gate.current === active && !signal.aborted

  async function run(task) {
    const active = gate.current
    if (active.busy || !live(active)) return
    active.busy = true
    setBusy(true)
    tell('')
    try { await task(active) }
    catch (e) {
      if (live(active)) {
        setReview(undefined)
        const message = {
          conflict: '保留の版・会話・候補が変わりました。一覧を更新し、もう一度確認してください。',
          busy: '処理と待機中の入力がなくなってから、もう一度確認してください。',
          full: '上限の64件です。不要な項目を却下してください。',
        }[e.message]
        tell(message || '結果を確認できません。再実行せずに一覧を更新してください。旧版を使っていた場合は、すべてのタブを読み込み直してください。')
      }
    } finally {
      if (live(active)) { active.busy = false; setBusy(false) }
    }
  }

  function request(op, values = {}) {
    return post({ sessionId, op, stamp: store?.generation, version: store?.version, ...values })
  }
  function reset() { setCards(undefined); setEdit(undefined); setReview(undefined); tell('') }
  function change(op, values) {
    run(async active => {
      const data = await request(op, values)
      if (!live(active)) return
      setStore(data)
      reset()
      if (op !== 'list') tell('一覧を更新しました。送信・起動はしていません。')
    })
  }
  const same = snapshot => {
    const now = target(ctx, sessionId)
    return now && now.binding === snapshot.binding && now.title === snapshot.title && now.updatedAt === snapshot.updatedAt
  }
  function inspect(id) {
    run(async active => {
      const snapshot = target(ctx, sessionId)
      if (!snapshot) throw Error('busy')
      const data = await request('review', { id })
      if (!live(active)) return
      if (!same(snapshot) || data.generation !== store.generation || data.version !== store.version) throw Error('conflict')
      setReview({ ...data, id, snapshot })
    })
  }
  function selectText() {
    run(async active => {
      const { id, snapshot, prompt, stamp, generation, version } = review
      if (!same(snapshot)) throw Error('conflict')
      const checked = await request('select', { id, stamp })
      if (!live(active)) return
      const field = preview.current
      if (!same(snapshot) || checked.generation !== generation || checked.version !== version
        || checked.stamp !== stamp || checked.prompt !== prompt || field?.value !== prompt) throw Error('conflict')
      field.focus()
      field.select()
      tell('本文を選択しました。コピーは手動です。入力欄と保留状態は変更していません。')
    })
  }
  function add(card) {
    setCards(undefined)
    setEdit({ id: crypto.randomUUID(), cardId: card?.cardId,
      draft: { title: card?.title ?? '', reason: card?.brief ?? '', instruction: '', checkpoint: 'idle' } })
  }
  function field(name, label, max) {
    const props = { disabled: busy, value: edit.draft[name], maxLength: max, autoComplete: 'off',
      onChange: e => setEdit({ ...edit, draft: { ...edit.draft, [name]: e.target.value } }) }
    return <label>{label}{name === 'title' ? <input {...props}/> : <textarea {...props} rows={name === 'reason' ? 2 : 4}/>}</label>
  }
  function save() {
    const { id, draft, cardId, existing } = edit
    if (Object.values(draft).some(text => !text.trim()) || /(?:^|\s)[/@!]\S|\x60\x60\x60|~~~/.test(draft.instruction))
      return tell('全項目を入力してください。コマンド、参照やコードフェンスは使えません。')
    change(existing ? 'edit' : 'add', { id, cardId, draft })
  }
  const button = (text, action, primary = false) =>
    <button type="button" className={primary ? 'primary' : ''} disabled={busy} onClick={action}>{text}</button>
  const entries = store?.entries.filter(item => item.phase !== 'dismissed') ?? []
  const targetName = ctx.sessions.list.getSnapshot().byId[sessionId]?.title || sessionId
  return <div className="tqi" role="region" aria-label={title()} onKeyDown={event => event.stopPropagation()}>
    <style>{css}</style>
    <strong>{targetName}</strong><small>対象：この会話のみ · {sessionId}</small>
    <p>保留案は DSH ホストに平文で保存します。入力欄への書き込み・自動コピー・送信・新規実行・承認は行いません。</p>
    <div role="status">{notice}</div>
    {edit ? <section>
      <strong>{edit.existing ? '保留案を編集' : '新しい保留案'}</strong>
      {edit.cardId && <small>候補カード {edit.cardId}。内容は未確認です。手順は自分で入力してください。</small>}
      <small>秘密・個人情報・実行コマンドを含めないでください。</small>
      {field('title', '見出し', 90)}{field('reason', '保留する理由', 400)}{field('instruction', '次に伝えたい内容', 1200)}
      <label>確認の目安<select disabled={busy} value={edit.draft.checkpoint} onChange={e =>
        setEdit({ ...edit, draft: { ...edit.draft, checkpoint: e.target.value } })}>
        <option value="idle">現在の作業が終わった後</option><option value="manual">自分で選んだとき</option>
      </select></label>
      {button('保留を保存', save, true)}{button('取り消す', reset)}
    </section> : review ? <section>
      <label>手動コピー用の本文<textarea ref={preview} readOnly rows={6} value={review.prompt}/></label>
      <small>選択前に会話と版を再確認します。必要なら自分でコピーし、貼り付け先と既存の下書きを確認してください。重複送信にはご注意ください。</small>
      {button('再確認して本文を選択', selectText, true)}{button('一覧に戻る', reset)}
    </section> : cards ? <section>
      <strong>未決定カードの候補</strong>
      <small>タイトルと概要だけを参照します。カード自体は実行・承認しません。</small>
      {cards.length === 0 && <p>この会話に利用できる候補はありません。</p>}
      {cards.map(card => <article key={card.cardId}><strong>{card.title}</strong><p>{card.brief}</p>
        {button('この候補から記入', () => add(card))}</article>)}
      {button('一覧に戻る', reset)}
    </section> : <>
      {button(store ? '一覧を更新' : 'この会話の保留を表示', () => change('list'), !store)}
      {store && <>
        {button('新規メモ', () => add(), true)}
        {button('候補カードを選ぶ', () => run(async active => {
          const result = await request('cards')
          if (result.generation !== store.generation) throw Error('conflict')
          if (live(active)) setCards(result.cards)
        }))}
        <p>{entries.length} 件 · 第{store.version}版</p>
        {entries.map(item => <article key={item.id} data-phase={item.phase}>
          <small>{labels[item.phase]} · 内容 第{item.rev}版 · {item.draft.checkpoint === 'idle' ? '作業後' : '手動確認'}</small>
          <strong>{item.draft.title}</strong>
          <p>{item.draft.reason}</p><pre>{item.draft.instruction}</pre>
          <small>{item.origin ? 'カード ' + item.origin.cardId + ' / ターン ' + item.origin.turn : '本人が記入'} · ID {item.id}</small>
          {item.phase === 'pending' && <>
            {button('本文を確認', () => inspect(item.id), true)}
            {button('編集', () => setEdit({ id: item.id, existing: true, draft: item.draft }))}
            {button('先送り', () => change('later', { id: item.id }))}
            {button('別作業のメモへ', () => change('separate', { id: item.id }))}
          </>}
          {(item.phase === 'later' || item.phase === 'separate') && button('保留に戻す', () => change('restore', { id: item.id }))}
          {['staged', 'reserved'].includes(item.phase) && <p>旧版の記録です。入力欄と送信履歴を自分で照合してください。再反映はできません。</p>}
          {button(['staged', 'reserved'].includes(item.phase) ? '一覧から除く' : '却下', () => change('dismiss', { id: item.id }))}
        </article>)}
      </>}
    </>}
  </div>
}

export const inject = []
export function apply(ctx) {
  ctx.inject(['slots', 'sidebarRightTabs', 'sessions'], scope => {
    function Body({ sessionId, useTabInfo, useAccess }) {
      const { tab } = useTabInfo()
      const allowed = useAccess('session/prompt')
      if (!tab.visible || tab.signal.aborted) return null
      if (!allowed || !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname))
        return <p>ローカル環境で会話の入力権限が必要です。</p>
      return <Panel key={sessionId} ctx={scope} sessionId={sessionId} signal={tab.signal}/>
    }
    const slot = 'sidebar.right.pane.tab'
    scope.effect(() => scope.slots.inject(slot, () => scope.slots.register({ name: slot, key: plugin }, Body)))
    scope.effect(() => scope.sidebarRightTabs.register({
      id: plugin, kind: 'tobkiri-deferred-instructions', title, keepMounted: true,
      guide: [{ id: 'open', order: 735, title, description: () => '追加の指示を保留し、確認後に手動コピー用の本文を選択します。' }],
    }))
  })
}
