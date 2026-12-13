import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { inspect, Invalid, messages } from './flow.js'
import { sample } from './example.js'
import { Graph, Inspector, Actions } from './graph.jsx'
import css from './studio.css'

const ID = 'tobkiri-flow-studio'
const start = inspect(JSON.stringify(sample))
function format(value) {
  const pretty = JSON.stringify(value, null, 2)
  return new TextEncoder().encode(pretty).length > 16384 ? JSON.stringify(value) : pretty
}

function Diagram({ size }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24"
    stroke="currentColor" fill="none" strokeWidth="1.6" strokeLinejoin="round">
    <rect x="8" y="2" width="8" height="6" rx="1.6"/><path d="M12 8v4M5 16v-4h14v4"/>
    <rect x="2" y="16" width="6" height="6" rx="1.4"/><rect x="16" y="16" width="6" height="6" rx="1.4"/>
  </svg>
}

async function call(body, signal) {
  const response = await fetch('/tobkiri/flow-studio', {
    method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
  })
  const value = await response.json()
  if (!response.ok) throw new Invalid(Object.hasOwn(messages, value?.error) ? value.error : 'failed')
  return value
}

function History({ record, show, archive }) {
  return <details className="tfs-history">
    <summary>保存した版と変更履歴（{record.history.length}）</summary>
    {record.history.map(version => <div key={version.revision} className="tfs-version">
      <div className="tfs-line">
        <b>版 {version.revision}</b><span>{new Date(version.savedAt).toLocaleString('ja-JP')} · 変更 {version.count} 件</span>
        <button type="button" onClick={() => show(version.revision)}>版 {version.revision} を見る</button>
      </div>
      <small>定義 {version.definitionHash.slice(0, 12)}　変更セット {version.changesHash.slice(0, 12)}</small>
      {archive?.revision === version.revision && <>
        <Actions actions={archive.actions}/>
        <p>読み取り専用 · 全体 SHA-256</p><code>{version.digest}</code>
        <pre tabIndex={0}>{archive.text}</pre>
      </>}
    </div>)}
  </details>
}

function Studio() {
  const [model, valid] = useState(start)
  const [raw, write] = useState(() => format(start.definition))
  const [invalid, mark] = useState('')
  const [issue, warn] = useState('')
  const [notice, tell] = useState('')
  const [selected, choose] = useState('lead')
  const [effective, preview] = useState(false)
  const [record, current] = useState(null)
  const [archive, show] = useState(null)
  const [catalog, list] = useState(null)
  const [target, pick] = useState('')
  const [confirm, ask] = useState(false)
  const [pending, busy] = useState(false)
  const [editing, setEditing] = useState('')
  const request = useRef(null)
  const { definition } = model
  const actions = definition.changes.actions
  const dirty = invalid || JSON.stringify(definition) !== (record?.text ?? JSON.stringify(start.definition))
  const graph = effective ? model.effective : model.base

  function clear() { warn(''); tell(''); ask(false) }
  function stage(form) {
    clear()
    setEditing(form)
  }
  function display(next, applied = false) {
    setEditing('')
    valid(next)
    mark('')
    preview(applied)
    const graph = applied ? next.effective : next.base
    if (!graph.nodes.some(n => n.id === selected)) choose(graph.nodes[0].id)
  }
  function edit(change, applied = false) {
    clear()
    try {
      const copy = structuredClone(definition)
      change(copy)
      const next = inspect(JSON.stringify(copy), record?.id)
      display(next, applied)
      write(format(next.definition))
      tell(record && JSON.stringify(next.definition) === record.text
        ? '保存した版 ' + record.revision + ' と同じ内容です。'
        : '編集に反映しました。まだ保存していません。')
    } catch (error) {
      warn((error instanceof Invalid ? error.message : messages.shape) + ' 元の定義は変えていません。')
    }
  }
  function input(text) {
    clear()
    write(text)
    try { display(inspect(text, record?.id)) }
    catch (error) { mark(error instanceof Invalid ? error.message : messages.syntax) }
  }

  async function load(op, revision) {
    if (request.current) return
    if ((op === 'read' || op === 'new') && dirty && confirm !== op) { ask(op); return }
    clear()
    if (op === 'new') {
      current(null)
      show(null)
      display(start)
      write(format(start.definition))
      tell('ひな形を開きました。別の定義を保存するには JSON の id を変更してください。')
      return
    }
    const ctrl = new AbortController()
    request.current = ctrl
    busy(true)
    try {
      const { epoch } = catalog ?? {}
      const body = op === 'catalog' ? { op } : op === 'save' ? {
        op, epoch, id: definition.id, revision: record?.revision ?? 0,
        digest: record?.digest ?? null, text: JSON.stringify(definition),
      } : { op: 'read', epoch, id: op === 'archive' ? record.id : target, revision: revision ?? null }
      const value = await call(body, ctrl.signal)
      if (request.current !== ctrl) return
      if (op === 'catalog') {
        if (!value?.epoch || !Array.isArray(value.rows)) throw new Invalid('failed')
        list(value)
        pick(value.rows[0]?.id ?? '')
      } else {
        if (value.epoch !== epoch || value.id !== body.id || !Array.isArray(value.history) ||
            !value.revision || (revision && value.revision !== revision)) throw new Invalid('stale')
        const next = inspect(value.text, body.id)
        if (op === 'archive') {
          // A read can reveal a newer saved version. Never advance the editor's save base here.
          const latest = value.history[0]
          if (latest?.revision > record.history[0]?.revision) {
            current({ ...record, history: value.history })
            list({ ...catalog, rows: catalog.rows.map(row => row.id === record.id
              ? { id: row.id, title: latest.title, revision: latest.revision } : row) })
          }
          show({ revision, actions: next.definition.changes.actions, text: format(next.definition) })
          return
        }
        if (op === 'save' && value.text !== body.text) throw new Invalid('failed')
        const { id, title } = next.definition
        list({ epoch, rows: [{ id, title, revision: value.revision }, ...catalog.rows.filter(row => row.id !== id)] })
        current(value)
        show(null)
        pick(id)
        display(next, next.definition.changes.actions.length > 0)
        write(format(next.definition))
        tell('版 ' + value.revision + (op === 'save' ? ' を保存しました。' : ' を読み込みました。'))
      }
    } catch (error) {
      if (request.current === ctrl) warn(error instanceof Invalid ? error.message : messages.failed)
    } finally {
      if (request.current === ctrl) { request.current = null; busy(false) }
    }
  }
  useEffect(() => {
    load('catalog')
    return () => { request.current?.abort(); request.current = null }
  }, [])

  return <section className="tfs" aria-label="Flow 編集">
    <style>{css}</style>
    <div className="tfs-body">
      <header><h1>Flow 編集</h1><span>定義専用 · 実行なし</span></header>
      <fieldset disabled={pending}>
        <div className="tfs-line tfs-toolbar">
          <select aria-label="保存済みの定義" value={target} onChange={e => { pick(e.target.value); ask(false) }}>
            {!target && <option value="">{catalog ? '保存済みの定義なし' : '保存済みの定義は未確認'}</option>}
            {catalog?.rows.map(row => <option key={row.id} value={row.id}>{row.title} · {row.id} · 版 {row.revision}</option>)}
          </select>
          <button disabled={!target || !!editing} onClick={() => load('read')}>最新版を開く</button>
          <button disabled={!!editing} onClick={() => load('new')}>ひな形を開く</button>
          {!catalog && <button onClick={() => load('catalog')}>一覧を再取得</button>}
          <button className="tfs-save" disabled={!catalog || !!invalid || !!editing || !!record && !dirty}
            onClick={() => load('save')}>版を保存</button>
        </div>
        {confirm && <p role="alert">未保存の編集を破棄します。続けるには同じボタンをもう一度押してください。
          <button onClick={() => ask(false)}>キャンセル</button></p>}
        <div className="tfs-line tfs-title">
          <h2>{definition.title}</h2>
          <small>Flow ID　{definition.id} · {record ? '版 ' + record.revision : '未保存'}{dirty ? ' · 編集中' : ''}</small>
        </div>
        {record && record.history[0]?.revision > record.revision &&
          <p>履歴の確認時点で {record.id} の保存先は版 {record.history[0].revision} です。未保存の編集を控えてから最新版を開いてください。</p>}
        <p className="tfs-note" role={invalid || issue ? 'alert' : 'status'}>
          {invalid ? invalid + ' 最後に検証できたグラフを表示しています。保存できません。'
            : issue || notice || (pending ? '読み込み中…'
              : editing ? '入力中です。反映または取り消してから保存してください。'
              : '検証済み。ノードを選んで接続や設定を編集できます。')}
        </p>
        <fieldset disabled={!!invalid}>
          <div className="tfs-line">
            <button disabled={!!editing} aria-pressed={!effective} onClick={() => preview(false)}>元の定義</button>
            <button disabled={!!editing} aria-pressed={effective} onClick={() => preview(true)}>変更後</button>
            <small>{graph.nodes.length} ノード · {graph.edges.length} 接続</small>
          </div>
          <div className="tfs-grid">
            <Graph graph={graph} selected={selected} locked={!!editing} choose={id => { clear(); choose(id) }}/>
            <Inspector key={JSON.stringify([selected, effective, definition])}
              model={model} selected={selected} effective={effective} edit={edit} stage={stage} editing={editing}/>
          </div>
          <h3>変更セット · {definition.implements}</h3>
          <Actions actions={actions} remove={!editing && (id => edit(d => {
            d.changes.actions = d.changes.actions.filter(a => a.id !== id)
          }, true))}/>
        </fieldset>
        <details>
          <summary>宣言 JSON を編集・読み込み</summary>
          <p>1件16 KiB まで。保存した定義の ID は固定です。設定欄の値は「設定を反映」で定義に取り込まれます。</p>
          <textarea aria-label="宣言 JSON" rows="16" spellCheck={false} autoComplete="off" disabled={!!editing}
            value={raw} onChange={e => input(e.target.value)}/>
          {invalid && <><p role="alert">{invalid}</p>
            <button onClick={() => input(format(definition))}>最後に検証できた JSON に戻す</button></>}
        </details>
        {record && <History record={record} archive={archive} show={revision => load('archive', revision)}/>}
      </fieldset>
    </div>
  </section>
}

function Panel({ generation }) {
  const connected = useSyncExternalStore(generation.subscribe, generation.getSnapshot)
  return connected ? <Studio key={connected.id}/> : null
}

export const inject = []
export function apply(ctx) {
  ctx.inject(['slots', 'connection'], scope => {
    if (!scope.connection.isLoopback || window.top !== window.self) return
    scope.slots.inject('main', () => scope.slots.register({
      name: 'main', key: ID, inject: () => ({ generation: scope.connection.generation }),
    }, Panel))
    scope.slots.inject('sidebar.panellist', () => scope.slots.register({
      name: 'sidebar.panellist', id: ID, order: 15, label: () => 'Flow 編集',
    }, Diagram))
  })
}
