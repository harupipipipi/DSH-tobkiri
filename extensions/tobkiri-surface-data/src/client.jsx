import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { openSurface } from './surface.js'
import { example, phases, noProof, proofJson, proofOwner } from './example.js'
import sample from '../sample.json'
import css from './surface.css'

const name = 'tobkiri-surface-data'
const renderer = { api: 'standard/1', kinds: ['display', 'status', 'choice', 'stop'] }
const errors = {
  json: 'JSON を読み取れません。', size: '定義は 8 KiB 以内です。', schema: '項目・文字・型を確認してください。',
  duplicate: '項目名が重複しています。', 'schema-version': '定義の版が一致しません。',
  renderer: '指定されたレンダラーを利用できません。', pattern: 'この表示部品は使えません。',
  operation: '登録された操作と契約が一致しません。', binding: 'データソース・対象・版が一致しません。',
  expired: '有効期限が切れました。', removed: '登録が削除されました。', replaced: '登録が変更されました。',
  denied: '選択を拒否しました。直前の値に戻しました。', 'read-only': 'この操作は読み取り専用です。',
  stale: 'この選択はもう有効ではありません。', outcome: '返された結果が契約と異なります。',
}
const buttonLabel = { running: '選択できます', waiting: '返答待ちです', done: '完了しました',
  loading: '更新しています', failed: '確認に失敗しました', disabled: '無効になっています', empty: '選択肢がありません' }

function Notice({ value }) {
  return <p role="alert" className="tbs-alert">
    <strong>{value.kind === 'unsupported' ? '未対応' : 'エラー'}</strong> · {errors[value.code] ?? '状態を確認できません。'}
  </p>
}

function Attention({ value, visible }) {
  const element = useRef()
  const [onScreen, setOnScreen] = useState(false)
  useEffect(() => {
    const node = element.current
    let inView = false
    const update = () => setOnScreen(inView && !document.hidden)
    const observer = new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; update() })
    observer.observe(node)
    document.addEventListener('visibilitychange', update)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', update)
    }
  }, [])
  return <span ref={element} className="tbs-note" data-tone={value?.tone ?? 'neutral'}>
    <span aria-hidden="true" className="tbs-dot"
      data-effect={visible && onScreen && value ? value.effect : 'none'} />
    {value?.label ?? '通常'}
  </span>
}

function Status({ part, visible }) {
  const { elapsed, current, total } = part
  const display = Math.floor(elapsed / 60) + ':' + String(elapsed % 60).padStart(2, '0')
  return <div className="tbs-status">
    <div className="tbs-row"><Attention value={part.attention} visible={visible} />
      <span>経過 {display}</span></div>
    <div className="tbs-row">
      <progress aria-label="進捗" value={current} max={total} />
      <strong>{current} / {total}</strong>
    </div>
    <details><summary>詳細</summary><p>{part.detail}</p></details>
  </div>
}

function View({ frame, notice, choose, visible }) {
  if (!frame?.parts) return frame ? <Notice value={frame} /> : null
  return <>
    <div className="tbs-row tbs-meta">
      <span>{frame.source.id} v{frame.source.version} · {frame.source.target} · 版 {frame.source.revision}</span>
      <strong role="status">{phases[frame.code]}</strong>
    </div>
    {frame.parts.map(part => {
      switch (part.kind) {
        case 'display':
          return <header key={part.kind}><h3>{part.title}</h3><p>{part.text}</p></header>
        case 'status':
          return <Status key={part.kind} part={part} visible={visible} />
        case 'choice':
          return <fieldset key={part.kind} aria-label="確認範囲" disabled={!part.enabled} aria-busy={frame.busy}>
            <legend>{frame.busy ? '選択を確認中…' :
              !part.enabled && frame.code === 'running' ? '読み取り専用です' : buttonLabel[frame.code]}</legend>
            <div className="tbs-options">{part.options.map(o =>
              <button key={o.id} aria-pressed={part.selected === o.id} value={o.id}
                onClick={() => choose(o.id)}>{o.label}</button>)}</div>
          </fieldset>
        case 'stop':
          return <div className="tbs-row" key={part.kind}>
            <button disabled>停止</button><small>参照のみ。停止権限はありません。</small>
          </div>
      }
    })}
    {notice && <Notice value={notice} />}
    {frame.result && <details className="tbs-receipt"><summary>選択結果 · {frame.result.value}</summary>
      <pre aria-label="選択結果">{JSON.stringify(frame.result, null, 2)}</pre></details>}
  </>
}

function Widget({ label, visible }) {
  const [draft, edit] = useState(sample)
  const [config, configure] = useState(() => ({ json: sample, phase: 'running', since: Date.now() }))
  const [frame, setFrame] = useState()
  const [notice, setNotice] = useState()
  const current = useRef()
  const timer = useRef()
  const editor = useRef()
  useLayoutEffect(() => {
    const owner = example(config.phase, config.since)
    const surface = openSurface(config.json, owner, renderer)
    current.current = surface
    setFrame(surface.view())
    setNotice(undefined)
    const expire = setTimeout(() => setFrame(surface.view()), Math.max(0, config.since + 300000 - Date.now()) + 5)
    return () => {
      clearTimeout(expire)
      clearTimeout(timer.current)
      surface.close()
      owner.remove()
      current.current = null
    }
  }, [config])

  function choose(value) {
    const surface = current.current
    const start = surface.choose(value)
    setFrame(surface.view())
    setNotice(undefined)
    if (start.kind !== 'pending') return setNotice(start)
    // The synthetic owner decides locally, after one visible optimistic step.
    timer.current = setTimeout(() => {
      if (current.current !== surface) return
      const reply = surface.complete(start.token)
      setFrame(surface.view())
      if (reply.kind !== 'selected') setNotice(reply)
    }, 450)
  }
  return <section className="tbs-card" aria-label={label}>
    <div className="tbs-row">
      <strong>{label}</strong>
      <label>表示例 <select aria-label="表示例" value={config.phase}
        onChange={e => configure({ ...config, phase: e.target.value })}>
        {Object.entries(phases).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      </select></label>
    </div>
    <View {...{ frame, notice, choose, visible }} />
    <details className="tbs-editor" ref={editor}>
      <summary>JSON 定義を編集</summary>
      <textarea aria-label="JSON 定義" rows={10} autoComplete="off" spellCheck={false} maxLength={8192}
        value={draft} onChange={e => edit(e.target.value)} />
      <div className="tbs-row">
        <button onClick={() => edit(sample)}>見本を入力</button>
        <button className="tbs-primary" onClick={() => {
          configure({ ...config, json: draft })
          editor.current.open = false
        }}>この定義を表示</button>
      </div>
    </details>
  </section>
}

function Preview({ visible }) {
  const [second, compare] = useState(false)
  return <section className="tbs" aria-label="UI 定義のプレビュー" spellCheck={false}>
    <div className="tbs-row"><strong>UI 定義のプレビュー</strong>
      <button onClick={() => compare(!second)}>{second ? '比較を閉じる' : '比較を追加'}</button></div>
    <p>合成データのみ。選択結果はこの画面にだけ残ります。下書きを選ぶと、拒否後に元の値へ戻ります。</p>
    <Widget label="表示 1" visible={visible} />
    {second && <Widget label="表示 2" visible={visible} />}
  </section>
}

export const inject = []
export function apply(ctx) {
  ctx.inject(['connection', 'sidebarRightTabs', 'slots'], scope => {
    if (!scope.connection.isLoopback) return
    const generation = scope.connection.generation
    function Body({ sessionId, useTabInfo, tobkiriSurfaceProof = noProof }) {
      const { tab } = useTabInfo()
      const connected = useSyncExternalStore(generation.subscribe, generation.getSnapshot)
      const proof = useSyncExternalStore(tobkiriSurfaceProof.subscribe, tobkiriSurfaceProof.getSnapshot)
      const owner = proofOwner(proof, sessionId, connected, tobkiriSurfaceProof)
      if (owner) {
        const frame = openSurface(owner.json, owner, renderer).view()
        if (frame.parts) return <section className="tbs" aria-label="登録表示の合成見本">
          <strong>{owner.json === proofJson ?
            '固定の合成データ · 表示のみ' : '固定の冊子をローカルで検証 · 表示のみ'}</strong>
          <View frame={frame} visible={tab.visible} />
        </section>
      }
      return connected && <Preview key={JSON.stringify([connected.id, sessionId, tab.id])} visible={tab.visible} />
    }
    scope.effect(() => {
      const style = document.createElement('style')
      style.textContent = css
      document.head.append(style)
      return () => style.remove()
    }, name + '.style')
    scope.effect(() => scope.sidebarRightTabs.register({
      id: name, kind: name, keepMounted: true, title: () => 'UI 定義',
      guide: [{ id: 'preview', order: 43, title: () => 'UI 定義', description: () => 'データだけの表示を確認' }],
    }), name + '.tab')
    const slot = 'sidebar.right.pane.tab'
    scope.effect(() => scope.slots.inject(slot, () =>
      scope.slots.register({ name: slot, key: name }, Body)), name + '.body')
  })
}
