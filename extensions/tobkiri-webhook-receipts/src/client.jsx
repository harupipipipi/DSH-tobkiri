import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { candidates, inspect, selectionLimit } from './receipt.js'
import css from './panel.css'

const id = 'tobkiri-webhook-receipts'
const labels = {
  inbox: '受信箱に記録・ターン未確認',
  removed: '入力を取り消し',
  claimed: '取り出し済み・ターン入力未確認',
  notEntered: 'ターン入力未確認',
  entered: 'ターン入力済み・終了未確認',
  completed: 'ターン正常終了',
  aborted: 'ターン取消',
  error: 'ターン失敗',
  blocked: 'ターンをブロック',
  'max-tokens': '出力上限',
  interrupted: '中断・結果未確認',
  excluded: '照合対象外',
  ambiguous: '入力の対応が不明・判定保留',
  unconfirmed: '受信箱への記録未確認',
  partial: '読取上限・判定保留',
  unknown: '記録または終了理由を確認できません',
}

function Icon({ size }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 21V3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2zM9 10h6m-6 4h4"/>
  </svg>
}

export const inject = []
export function apply(ctx) {
  ctx.inject(['slots', 'connection', 'remote', 'remote.session', 'remoteAccess', 'sessions',
    'uiSession', 'workspaces'], scope => {
    // Page baseline gates the UI only. The standard Gateway still authorizes
    // every session/follow. Never reuse the page baseline after a reset.
    let current = true
    const permitted = () => {
      const baseline = globalThis.__DSH_REMOTE_ACCESS__
      return current && baseline?.type === 'baseline' && baseline.owner === true &&
        scope.connection.isLoopback === true
    }
    if (!permitted()) return
    scope.on('connection/reset', () => { current = false })
    scope.remoteAccess.whenAccess('session/list', function* () {
      // WorkspaceSource uses receiver-bound methods. React invokes them unbound.
      const source = s => ({ subscribe: fn => s.subscribe(fn), getSnapshot: () => s.getSnapshot() })
      const api = {
        permitted, list: source(scope.sessions.list), spaces: source(scope.workspaces.list),
        watch: (id, fn) => scope.uiSession.whenAccess(id, 'session/follow', fn),
        follow: (request, signal) => scope.remote.session.follow(request, signal),
        reset: fn => scope.on('connection/reset', fn),
      }
      yield scope.slots.inject('main', () => scope.slots.register({ name: 'main', key: id, inject: () => ({ api }) }, Panel))
      yield scope.slots.inject('sidebar.panellist', () => scope.slots.register({
        name: 'sidebar.panellist', id, order: 14, label: () => 'Webhook 受信記録',
      }, Icon))
    })
  })
}

function Receipt({ row, n }) {
  return <li data-state={row.status}>
    <header><h3>記録 {n}</h3><strong>{row.status === 'unknown' && row.end != null
      ? '終了記録あり・実行結果との対応は不明' : labels[row.status]}</strong></header>
    <code>{row.sessionId}</code>
    {row.inbox != null && <dl>
      <dt>受信箱</dt><dd>記録 #{row.inbox}{row.removed != null && ' → 取消 #' + row.removed}</dd>
      {row.claim != null && <>
        <dt>ターン 1</dt><dd>開始 #{row.start} · 取り出し #{row.claim}
          {row.end != null ? ' · 終了 #' + row.end : ' · 終了未確認'}</dd>
        <dt>入力</dt><dd>{row.input != null ? 'ステップ 1 · 発言 #' + row.input : '発言の追記を確認できません'}</dd>
        {row.input != null && <>
          <dt>応答本文</dt><dd>{row.reply != null ? '記録あり #' + row.reply : '最終応答を確認できません'}</dd>
        </>}
      </>}
      <dt>読取位置</dt><dd>#{row.cursor}</dd>
    </dl>}
    {!!row.duplicates.length && <p className="twr-warning">記録 {row.duplicates.join('、')} と配信・規則の識別子が重複。二重実行の有無は未確認です。</p>}
    {!!row.siblings.length && <p>記録 {row.siblings.join('、')} と配信識別子は同じですが、処理規則が異なります。</p>}
  </li>
}

function Panel({ api }) {
  const list = useSyncExternalStore(api.list.subscribe, api.list.getSnapshot)
  const spaces = useSyncExternalStore(api.spaces.subscribe, api.spaces.getSnapshot)
  const [picked, pick] = useState([])
  const [view, show] = useState({})
  const stop = useRef(null)
  function clear() {
    stop.current?.()
    show({})
  }
  useEffect(() => {
    const off = api.reset(() => { clear(); pick([]); show({ reset: true }) })
    return () => { off(); stop.current?.() }
  }, [api])
  if (view.reset || !api.permitted()) return <p role="status">接続が変わりました。ページを再読み込みしてください。</p>

  const visible = candidates(list, spaces)
  const selection = picked.filter(id => visible.includes(id))
  const currentRows = view.rows && selection.length === picked.length && view.rows
  const change = ids => { clear(); pick(ids) }
  function check() {
    stop.current?.()
    show({ busy: true })
    stop.current = inspect(api, selection, rows => {
      show(rows ? { rows, at: new Date().toLocaleString('ja-JP') } : { failed: true })
    })
  }
  return <section className="twr-panel" aria-label="Webhook 受信記録">
    <style>{css}</style>
    <div>
      <h1>Webhook 受信記録</h1>
      <p>HTTP 受付だけでは、処理が終わったか分かりません。ここでは受信箱から最初のターンまでを確認できます。外部には返信しません。</p>
      <fieldset>
        <legend>この端末で照合する会話（最大 {selectionLimit} 件）</legend>
        {!visible.length && <p>表示できる Webhook 会話の候補はありません。</p>}
        <div>{visible.map(id => <label key={id}>
          <input type="checkbox" checked={selection.includes(id)}
            disabled={!selection.includes(id) && selection.length >= selectionLimit}
            onChange={e => change(e.target.checked ? [...selection, id] : selection.filter(v => v !== id))}/>
          <span>{Number.isFinite(list.byId[id]?.updatedAt) &&
            <small>会話更新　{new Date(list.byId[id].updatedAt).toLocaleString('ja-JP')}</small>}
            <code>{id}</code></span>
        </label>)}</div>
      </fieldset>
      <small>選択した会話の履歴を照合時のみ読みます。会話の本文や送信元は表示・保存しません。</small>
      <nav>
        <button disabled={!selection.length || view.busy} onClick={check}>{view.rows ? 'もう一度照合' : '選んだ記録を照合'}</button>
        <button onClick={() => change([])}>選択と結果を消す</button>
      </nav>
      {view.busy && <p role="status">記録を照合しています…</p>}
      {view.failed && <p role="alert">記録または権限を確認できません。結果を消しました。</p>}
      {currentRows && <>
        <h2>照合結果</h2><small>{view.at} 時点</small>
        <ol>{currentRows.map((row, i) => <Receipt key={row.sessionId} row={row} n={i + 1}/>)}</ol>
        <p>正常終了は課題の達成や外部への送達を保証しません。HTTP 応答は会話から判定できません。重複の比較は選んだ記録のうち、配信と規則を識別できたものに限ります。</p>
      </>}
    </div>
  </section>
}
