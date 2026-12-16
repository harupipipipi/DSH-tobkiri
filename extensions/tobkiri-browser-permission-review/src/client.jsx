import React, { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { readManifest, compare, sections } from './review.js'
import css from './panel.css'

const id = 'tobkiri-browser-permission-review'
const label = '拡張の権限比較'
const messages = {
  file: 'フォルダーではなく manifest.json を 1 個だけ選んでください。',
  changed: '選んだファイルを読み取れません。選び直してください。',
  json: 'UTF-8 の厳密な JSON ではありません。',
  duplicate: 'キーの重複で宣言を特定できません。',
  mv3: 'Manifest V3 以外は対象外です。',
  size: 'ファイルサイズ・入れ子・項目数の上限を確認してください。',
  version: '版番号の形式を確認してください。',
  pattern: 'この画面では比較できない URL パターンがあります。',
  crypto: 'この環境では原本の SHA-256 を確認できません。',
}
const states = {
  single: '候補版のみ',
  identical: '2 つの manifest.json は同じ SHA-256 です',
  repacked: '版番号は同等ですが、manifest.json の内容が異なります',
  older: '候補の版番号が古くなっています',
  newer: '候補の版番号が新しくなっています',
}
const changes = { current: '宣言', added: '＋ 追加', removed: '− 削除', kept: '共通', unknown: '照合不可' }

function Icon({ size }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M8 3H3v18h5m8-18h5v18h-5M8 8h8m-4-4v8m-4 4h8"/>
  </svg>
}

export const inject = []
export function apply(ctx) {
  ctx.inject(['slots', 'connection'], scope => {
    // Only a page-visibility guard. Never a browser grant or an authority for installation.
    const { generation, state } = scope.connection ?? {}
    const localOwner = () => {
      const baseline = globalThis.__DSH_REMOTE_ACCESS__
      return baseline?.type === 'baseline' && baseline.owner === true &&
        scope.connection?.isLoopback === true
    }
    if (!localOwner() || ![generation, state].every(source =>
      typeof source?.getSnapshot === 'function' && typeof source.subscribe === 'function')) return

    // A cold page's first ready also emits connection/reset. Ignore that
    // one notification only while establishing generation one. A reset
    // after readiness was already established revokes even without a new id.
    let awaitingInitialReset = generation.getSnapshot() === undefined
    let revoked = false
    const resetListeners = new Set()
    scope.on('connection/reset', () => {
      if (revoked) return
      const initial = awaitingInitialReset && localOwner() && state.getSnapshot() === 'connected' &&
        generation.getSnapshot()?.id === 1
      awaitingInitialReset = false
      revoked = !initial
      for (const notify of resetListeners) notify()
    })
    const permitted = () => !awaitingInitialReset && !revoked && localOwner() &&
      state.getSnapshot() === 'connected' && generation.getSnapshot()?.id === 1
    const subscribe = update => {
      const offGeneration = generation.subscribe(update)
      const offState = state.subscribe(update)
      resetListeners.add(update)
      return () => { resetListeners.delete(update); offState(); offGeneration() }
    }
    const api = { permitted, subscribe }
    scope.slots.inject('main', () => scope.slots.register({
      name: 'main', key: id, inject: () => ({ api }),
    }, ReadyPanel))
    scope.slots.inject('sidebar.panellist', () => scope.slots.register({
      name: 'sidebar.panellist', id, order: 16, label: () => label,
    }, Icon))
  })
}

function Summary({ title, record }) {
  return <article>
    <h3>{title}　v{record.version}</h3>
    <bdi>{record.name}</bdi>
    <p>最小 Chrome 版：{record.minimum ?? '指定なし'}</p>
    <small>manifest.json · SHA-256</small>
    <code>{record.digest}</code>
    {record.unknown.map(s => <p key={s} className="tbr-note">{s}</p>)}
    {record.notes.map(s => <p key={s}>{s}</p>)}
  </article>
}

function Comparison({ candidate, previous }) {
  const { diff, status, promoted } = compare(candidate, previous)
  return <div aria-label="宣言の照合結果">
    <h2 role="status">{states[status]}</h2>
    {!!promoted.length && <p className="tbr-note">任意だった指定が必須に追加されました：{promoted.join('、')}</p>}
    <div className="tbr-pair">
      <Summary title="候補版" record={candidate}/>
      {previous && <Summary title="比較元" record={previous}/>}
    </div>
    <p>名称と版は自己申告です。同じ拡張かどうかや、コード・署名・互換性・実際の権限は確認できません。</p>
    {previous && <p>追加・削除は比較元から見た宣言の違いです。削除された宣言の範囲を、別の宣言が含むこともあります。</p>}
    {Object.entries(sections).map(([key, title]) => <div className="tbr-group" key={key}>
      <h3>{title}</h3>
      {diff[key].length === 0 ? <span>宣言なし</span> :
        <ul>{diff[key].map(({ text, change }, i) => <li key={i}>
          <span data-change={change}>{changes[change]}</span><bdi>{text}</bdi>
        </li>)}</ul>}
    </div>)}
  </div>
}

function ReadyPanel({ api }) {
  const permitted = useSyncExternalStore(api.subscribe, api.permitted)
  return permitted ? <Panel api={api}/> : <p role="status">接続が変わりました。再読み込みしてください。</p>
}

function Panel({ api }) {
  const [files, setFiles] = useState({})
  const [view, setView] = useState({})
  const generation = useRef(0)
  function clear(next, message = {}) {
    ++generation.current
    setFiles(next)
    setView(message)
  }
  useLayoutEffect(() => () => { ++generation.current }, [api])

  function choose(event, key) {
    const element = event.currentTarget
    const file = element.files?.length === 1 && element.files[0]
    element.value = ''
    if (!file || !api.permitted()) return clear({}, { error: messages.file })
    clear({ ...files, [key]: file })
  }
  async function check() {
    if (!api.permitted() || !files.candidate || view.busy) return
    const turn = ++generation.current
    const valid = () => turn === generation.current && api.permitted()
    setView({ busy: true })
    let side = '候補版'
    try {
      const candidate = await readManifest(files.candidate)
      if (!valid()) return
      side = '比較元'
      const previous = files.previous ? await readManifest(files.previous) : undefined
      if (valid()) setView({ result: { candidate, previous } })
    } catch (error) {
      const message = Object.hasOwn(messages, error?.message) ? messages[error.message] : '比較できない形式です。'
      if (valid()) setView({ error: side + '：' + message })
    }
  }
  const blockDrop = event => { event.preventDefault(); event.stopPropagation() }
  return <section className="tbr-panel" aria-label={label} onDropCapture={blockDrop} onDragOverCapture={blockDrop}>
    <style>{css}</style>
    <div>
      <small>MANIFEST V3　/　ローカルでの事前確認</small>
      <h1>{label}</h1>
      <p>候補の manifest.json を選びます。変更点を見るには比較元も指定してください。ブラウザーへの接続、拡張の導入や許可は行いません。</p>
      <div className="tbr-pair">
        {[['candidate', '候補版'], ['previous', '比較元（任意）']].map(([key, title]) => <label key={key}>
          <strong>{title}</strong>
          <input type="file" accept=".json,application/json" aria-label={title} onChange={e => choose(e, key)}/>
          <span>{files[key] ? '選択済み · ' + files[key].size + ' B　選び直す' : 'ファイルを選ぶ'}</span>
        </label>)}
      </div>
      <p><small>各 64 KiB まで。確認時のみこの画面で読み取り、ファイルの保存や送信はしません。</small></p>
      <nav>
        <button type="button" disabled={!files.candidate || view.busy} onClick={check}>宣言を確認</button>
        <button type="button" onClick={() => clear({})}>選択と結果を消す</button>
      </nav>
      {view.busy && <p role="status">確認中…</p>}
      {view.error && <p role="alert" className="tbr-note">{view.error}</p>}
      {view.result && <Comparison {...view.result}/>}
    </div>
  </section>
}
