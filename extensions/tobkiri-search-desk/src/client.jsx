import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { classify, choices, hosts, plan } from './routes.js'
import { act, ID, prepare } from './actions.js'
import css from './desk.css'

function Lens({ size = 22 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" strokeWidth="1.8" stroke="currentColor"
    fill="none" strokeLinecap="round" aria-hidden="true">
    <circle cx="10" cy="10" r="6.8"/><path d="m15.2 15.2 5.4 5.4"/>
  </svg>
}

const feedback = {
  stale: '確認の有効期限が切れたか、宛先が変わりました。もう一度確認してください。',
  requested: 'ブラウザーに開く操作を依頼しました。移動の完了は確認できません。',
  'open-failed': 'ページを開けませんでした。別の宛先には送りません。',
  prepared: '現在の会話に下書きを用意しました。送信していません。',
  blocked: '下書きを準備できません。会話と入力欄の状態を確認してください。',
  preserved: '入力欄に下書きか添付があります。上書きしていません。',
  empty: '新しい空の会話を選んでから、この画面に戻ってください。',
  attachment: '添付やドロップには対応していません。ファイルを読み込んだり送ったりしません。',
  denied: 'この操作は現在利用できません。別の経路に切り替えません。',
}

function Review({ preview, accept, back }) {
  const { detail, binding } = preview
  return <section className="tsd-review" aria-label="操作の確認">
    <h2>{detail.href ? '外部ページを開く前に' : '下書きを渡す前に'}</h2>
    {detail.href ? <>
      <p>送信先　<strong><bdi>{detail.host}</bdi></strong>（HTTPS）</p>
      {detail.query && <p>送る語句　<strong><bdi>{detail.query}</bdi></strong></p>}
      <code dir="ltr">{detail.href}</code>
      <p>外部ブラウザーに渡します。開いた先やブラウザーの履歴に残る可能性があります。</p>
    </> : <>
      <p>渡す先　<strong>現在の空の会話</strong>（ID 末尾 <bdi>{binding.sessionId.slice(-8)}</bdi>）</p>
      <div className="tsd-draft">{detail.prompt}</div>
      <p>この操作では検索もモデルへの送信もしません。下書きは通常の入力欄に保存される場合があります。既存の下書きは置き換えません。</p>
    </>}
    <div className="tsd-line">
      <button type="button" onClick={back}>取り消す</button>
      <button type="button" className="tsd-primary" onClick={accept}>
        {detail.query ? 'Google に語句を送って開く' : detail.href ? '外部で開く' : '未送信の下書きを入れる'}
      </button>
    </div>
  </section>
}

function Desk({ api }) {
  const [raw, change] = useState('')
  const [override, select] = useState('')
  const [site, choose] = useState('')
  const [preview, review] = useState()
  const [notice, notify] = useState('')
  const [locked, lock] = useState(false)
  const field = useRef(null), active = useRef()
  const item = classify(raw)
  const valid = Object.hasOwn(choices, item.kind)
  const route = valid ? override || item.kind : ''
  const ready = plan(raw, route, site)
  const external = route === 'web' || route === 'url'

  function cancel() {
    active.current = undefined
    review(undefined)
    choose('')
    notify('')
  }
  function reset() {
    cancel()
    change('')
    select('')
    lock(false)
  }
  useEffect(() => {
    const hide = () => reset()
    const conceal = () => {
      if (!document.hidden) return
      if (active.current) cancel()
      else choose('')
    }
    window.addEventListener('pagehide', hide)
    document.addEventListener('visibilitychange', conceal)
    return () => {
      active.current = undefined
      window.removeEventListener('pagehide', hide)
      document.removeEventListener('visibilitychange', conceal)
    }
  }, [])
  useEffect(() => {
    if (!preview) return
    const timer = window.setTimeout(() => {
      if (active.current !== preview) return
      cancel()
      notify(feedback.stale)
    }, Math.max(0, Math.ceil(preview.expires - performance.now())))
    return () => window.clearTimeout(timer)
  }, [preview])
  function reject(reason) {
    reset()
    if (field.current) field.current.value = ''
    lock(true)
    notify(reason)
  }
  function edit(value, pasted = false) {
    if (locked || preview) return
    const input = classify(value)
    if (input.kind === 'blocked' && (input.clear || pasted)) return reject(input.reason)
    cancel()
    select('')
    change(value)
  }
  function paste(event) {
    event.preventDefault()
    event.stopPropagation()
    if (locked || preview) return
    const clip = event.clipboardData
    if (!clip || clip.files.length || !clip.types.includes('text/plain')) return reject(feedback.attachment)
    const target = event.currentTarget
    edit(raw.slice(0, target.selectionStart) + clip.getData('text/plain') + raw.slice(target.selectionEnd), true)
  }
  function check() {
    if (active.current || !ready || field.current?.value !== raw) return
    try {
      const next = api.prepare(raw, route, site)
      if (!next) return notify(external ? feedback.denied : feedback.empty)
      active.current = next
      review(next)
      notify('')
    } catch { notify(feedback.denied) }
  }
  function commit(event) {
    if (!event.isTrusted || !preview || active.current !== preview) return
    const snapshot = preview
    cancel()
    if (field.current?.value !== raw) return notify(feedback.stale)
    try {
      const result = api.confirm(snapshot, raw, route, site)
      if (result === 'requested' || result === 'prepared') reset()
      notify(feedback[result])
    } catch { notify(feedback.denied) }
  }

  return <section className="tsd" aria-label="検索ホーム"
    onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); e.stopPropagation(); reject(feedback.attachment) }}
    onKeyDown={e => { if (e.key === 'Escape' && preview) { e.stopPropagation(); cancel() } }}>
    <style>{css}</style>
    <div className="tsd-body">
      <header><Lens size={24}/><h1>検索ホーム</h1><small>入力中は送信しません</small></header>
      <label htmlFor="tsd-query">調べたいことや URL</label>
      <textarea id="tsd-query" rows={2} value={raw} readOnly={!!preview || locked} ref={field}
        placeholder="例：月の満ち欠けはなぜ起きる？" autoCorrect="off" autoCapitalize="off"
        autoComplete="off" spellCheck={false} onChange={e => edit(e.currentTarget.value)}
        onPaste={paste} onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault()
        }}/>
      <div className="tsd-line tsd-meta">
        <small>1行・240文字まで。秘密情報は入力しないでください。</small>
        <button type="button" onClick={() => { reset(); field.current?.focus() }}>{locked ? '入力し直す' : 'クリア'}</button>
      </div>
      {item.kind === 'blocked' && <p role="alert">{item.reason}</p>}
      {notice && <p role={notice === feedback.requested || notice === feedback.prepared ? 'status' : 'alert'}>{notice}</p>}
      {!preview && !locked && <>
        <fieldset>
          <legend>経路</legend>
          <div className="tsd-line">{Object.entries(choices).map(([mode, label]) =>
            <button type="button" key={mode} aria-pressed={mode === route}
              disabled={!valid || (item.kind === 'url') !== (mode === 'url')}
              onClick={() => { cancel(); select(mode) }}>{label}</button>)}</div>
        </fieldset>
        {valid ? <>
          <p role="status">{override && override !== item.kind
            ? '選択中：' + choices[route] + '（手動）。元の提案：' + choices[item.kind] + '。'
            : '提案：' + choices[item.kind] + '。'}{item.reason}</p>
          {route === 'web' && <>
            <label>検索先
              <select value={site} onChange={event => { choose(event.currentTarget.value); notify('') }}>
                <option value="">選んでください</option>
                <option value="google">Google 検索ページ（www.google.com）</option>
              </select>
            </label>
            <small>ブラウザーで開く経路です。ここでは検索結果を読み込みません。</small>
          </>}
          {route === 'url' && <small>リンクは検索や下書きには渡しません。</small>}
          {!external && <small>現在の空の会話の入力欄にだけ渡せます。ここでは検索・AI回答・添付の送信は行いません。</small>}
          <div className="tsd-actions">
            <button type="button" className="tsd-primary" disabled={!ready} onClick={check}>
              {external ? '行き先を確認' : '下書きを確認'}
            </button>
          </div>
        </> : <small>語句か質問を入力すると経路を提案します。URL は登録済みの公開サイトの HTTPS リンクのみです。</small>}
      </>}
      {preview && <Review preview={preview} accept={commit} back={cancel}/>}
      {!preview && <details className="tsd-hosts">
        <summary>利用できる URL</summary>
        <p>HTTPS のみ。ポート・クエリ・断片や認証用のパスなどは使えません。</p>
        <p>{hosts.join(' / ')}</p>
      </details>}
    </div>
  </section>
}

function Panel({ api }) {
  const state = api.generation
  const current = useSyncExternalStore(state.subscribe, state.getSnapshot)
  return current ? <Desk key={current.id} api={api} /> : null
}

export const inject = []
export function apply(ctx) {
  ctx.inject(['connection', 'slots', 'layout', 'sessions', 'uiSession', 'workspaces'], scope => {
    if (!scope.connection.isLoopback || window.top !== window.self) return
    const api = {
      generation: scope.connection.generation,
      prepare: (raw, route, site) => prepare(scope, raw, route, site, performance.now()),
      confirm: (snapshot, raw, route, site) =>
        act(scope, snapshot, raw, route, site, performance.now(), (...args) => window.open(...args)),
    }
    scope.slots.inject('main', () => scope.slots.register({
      name: 'main', key: ID, inject: () => ({ api }),
    }, Panel))
    scope.slots.inject('sidebar.panellist', () => scope.slots.register({
      name: 'sidebar.panellist', id: ID, order: 14, label: () => '検索ホーム',
    }, Lens))
  })
}
