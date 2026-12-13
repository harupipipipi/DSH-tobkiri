import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import css from './style.css'

const id = 'tobkiri-search-providers'
const modes = { one: '1社のみ', on429: '429 応答時だけ次へ', both: '正常応答後にもう1社にも送信' }
const findings = { ok: '応答確認済み', rate: '429 応答', rejected: 'エラー応答', invalid: '形式不明',
  unknown: '到達不明', aborted: '中止・時間切れ' }
const pendingMessage = '結果未確認。再送すると再度課金されることがあります。'

function Icon({ size }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.7" aria-hidden="true">
    <circle cx="10" cy="10" r="7"/><path d="M15 15l6 6M6 8h8M6 12h5"/>
  </svg>
}

function Desk() {
  const [snapshot, update] = useState(null)
  const [preview, review] = useState(null)
  const [mode, select] = useState('one')
  const [result, show] = useState(null)
  const [issue, warn] = useState('')
  const [busy, block] = useState(false)
  const [now, tick] = useState(Date.now)
  const active = useRef(null)
  const notice = useRef(null)
  // Keep the draft mounted, not the old selection or balance on display.
  const info = snapshot?.outdated ? null : snapshot
  const primary = snapshot?.rows.find(row => row.name === snapshot.primary)
  const other = snapshot?.rows.find(row => row.name !== snapshot.primary)
  const standard = info?.rows.find(row => row.name === info.standard)
  const pairReady = snapshot?.pair && other?.ready
  const unavailable = mode !== 'one' && !pairReady
  async function request(input, refresh = false) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    block(true)
    if (input.op === 'status') update(last => last && { ...last, outdated: true })
    if (!refresh) warn('')
    if (input.op !== 'status') show(null)
    if (input.op === 'confirm' || input.op === 'cancel') review(null)
    try {
      const response = await fetch('/tobkiri/search-providers', {
        method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(18000)]),
      })
      const value = await response.json()
      if (active.current !== controller) return
      if (!response.ok) warn(value.error || '設定を確認してください。')
      else if (input.op === 'status') update(value)
      else if (input.op === 'preview') review(value)
      else if (input.op === 'confirm') show(value)
    } catch {
      if (!controller.signal.aborted) warn(input.op === 'confirm' ? pendingMessage : '接続を確認してください。')
    } finally {
      if (active.current === controller) {
        active.current = null
        block(false)
        tick(Date.now())
        if (input.op === 'confirm') {
          select('one')
          update(null)
          void request({ op: 'status' }, true)
        }
      }
    }
  }
  useEffect(() => {
    void request({ op: 'status' })
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => { clearInterval(timer); active.current?.abort(); active.current = null }
  }, [])
  useEffect(() => { notice.current?.scrollIntoView({ block: 'nearest' }) }, [preview, result, info])
  function inspect(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const input = { primary: primary.name, mode, attempts: mode === 'one' ? 1 : Number(form.get('attempts')),
      count: Number(form.get('count')), query: form.get('query'), from: form.get('from'), to: form.get('to'),
      include: form.get('include'), exclude: form.get('exclude'), region: form.get('region') }
    if (mode !== 'one') input.second = form.get('second')
    void request({ op: 'preview', input })
  }
  return <section className="tbsp" aria-label="検索 API">
    <style>{css}</style>
    <div className="tbsp-page">
      <h1>検索 API</h1>
      <p>送信前に、検索語と送信先を確認します。機密情報は入力しないでください。</p>
      <div className="tbsp-line">
        <button disabled={busy || !!preview} onClick={() => request({ op: 'status' })}>状態を更新</button>
        {info && <b>本日残り {info.quota.remaining} / {info.quota.limit} 回（UTC）</b>}
      </div>
      <div className="tbsp-grid">
        {info?.rows.map(row => <article key={row.id}>
          <h2>{row.title}　{row.name === info.primary && <small>選択中</small>}</h2>
          <p>{row.controls}</p>
          <p>登録済み · {!row.enabled ? '無効' : row.ready ? '専用キー設定済み' : '専用キー未確認'}</p>
          <small>直近の試行：{row.seen === null ? '未確認' : <>
            {findings[row.status]} · {new Date(row.seen).toLocaleTimeString('ja-JP')}
            {(row.stale || now < row.seen || now - row.seen >= 300000) && ' · 古い情報'}
          </>}</small>
        </article>)}
      </div>
      {snapshot?.outdated && <p role="status">{busy ? '状態を確認中…' : '現在の送信先と残り回数は未確認です。状態を更新してください。'}</p>}
      {info && <p>標準検索の設定：{standard ? standard.title + ' の単独検索のみ許可' : '本拡張からの自動送信なし'}。
        {standard && standard !== primary && '現在の選択とは一致しません。'}
        登録やキーの有無だけでは、接続・課金状態は確認できません。</p>}
      {info && !primary && <p>プロファイルで許可し、標準の Web 検索設定で1社を選んでから「状態を更新」を押してください。</p>}
      {primary && <form hidden={!info} onSubmit={inspect} onChange={() => { show(null); warn('') }}>
        <fieldset disabled={!info || !!preview || busy || !primary.ready}>
          <label>検索語<input name="query" required maxLength={240} autoComplete="off" spellCheck={false}/></label>
          <div className="tbsp-grid">
            <label>送信方法<select value={mode} onChange={e => select(e.target.value)}>
              {Object.entries(modes).map(([key, label]) => <option key={key} value={key}
                disabled={key !== 'one' && !pairReady}>{label}</option>)}
            </select></label>
            <label>表示上限（1〜10）<input name="count" type="number" required min="1" max="10" defaultValue="5"/></label>
            {unavailable && <p>追加の送信先を確認できません。状態を更新するか、送信方法を選び直してください。</p>}
            {mode !== 'one' && !unavailable && <>
              <label>追加の送信先<select key={other.id} name="second" required defaultValue="">
                <option value="">選択してください</option><option value={other.name}>{other.title}</option>
              </select></label>
              <label>今回の送信上限<select name="attempts" required defaultValue="">
                <option value="">選択してください</option><option value="1">1回</option><option value="2">2回</option>
              </select></label>
            </>}
            <label>開始日<input type="date" name="from"/></label><label>終了日<input type="date" name="to"/></label>
            <label>対象ドメイン（Tavily）<input name="include" autoComplete="off"/></label>
            <label>除外ドメイン（Tavily）<input name="exclude" autoComplete="off"/></label>
            <label>地域（Brave）<select name="region">
              <option value="">指定なし</option><option value="JP">日本</option><option value="US">米国</option>
            </select></label>
          </div>
          <button disabled={!info?.quota.remaining || unavailable}>送信内容を確認</button>
        </fieldset>
      </form>}
      {preview && <aside ref={notice}>
        <h2>送信前の確認</h2>
        <p>検索語：<bdi>{preview.query}</bdi></p>
        <ol>{preview.destinations.map(url => <li key={url}>{url}</li>)}</ol>
        <p>{modes[preview.mode]} · 最大 {preview.attempts} 回 · 各社に最大 {preview.count} 件を要求、表示は計 {preview.count} 件まで</p>
        <p>日付：{preview.from ? preview.from + ' ～ ' + preview.to : '指定なし'} · 地域：{preview.region || '指定なし'}
          <br/>対象：{preview.include || '指定なし'} · 除外：{preview.exclude || '指定なし'}</p>
        <p>日付は各社の判定に従います。開始した送信ごとに枠を消費します。到達不明やエラーでも請求される場合があります。</p>
        <button disabled={busy || now >= preview.expires} onClick={() => request({ op: 'confirm', ticket: preview.ticket })}>
          {now >= preview.expires ? '確認期限切れ' : preview.mode === 'one' ? 'この1社に送信' : 'この順序と条件で送信'}
        </button>
        <button disabled={busy} onClick={() => request({ op: 'cancel', ticket: preview.ticket })}>取り消す</button>
      </aside>}
      {issue && <p role="alert">{issue}</p>}
      {result && <aside ref={notice} role="status">
        <h2>{result.partial ? '一部の結果' : '試行結果'}</h2>
        {(now < result.seen || now - result.seen >= 300000) && <strong>古い結果です。</strong>}
        <p>{result.summary}</p>
        <p>外部の未検証データです。{result.truncated && '一部を非表示にしています。'}</p>
        <ol>{result.sources.map(row => <li key={row.url}><bdi>{row.title}</bdi><br/><code>{row.url}</code></li>)}</ol>
      </aside>}
    </div>
  </section>
}

function Panel({ generation }) {
  const session = useSyncExternalStore(generation.subscribe, generation.getSnapshot)
  return session ? <Desk key={session.id}/> : null
}
export const inject = []
export function apply(ctx) {
  ctx.inject(['slots', 'connection'], scope => {
    if (!scope.connection.isLoopback || window.top !== window.self) return
    scope.slots.inject('main', () => scope.slots.register({
      name: 'main', key: id, inject: () => ({ generation: scope.connection.generation }),
    }, Panel))
    scope.slots.inject('sidebar.panellist', () => scope.slots.register({
      name: 'sidebar.panellist', id, order: 16, label: () => '検索 API',
    }, Icon))
  })
}
