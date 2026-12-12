import React, { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { MAX_COUNT, offer, ZipProblem } from './zip.js'
import css from './zip.css'

const id = 'tobkiri-deliverable-zip'
const slot = 'conversation.chat.turnTail'
const size = bytes => bytes.toLocaleString('ja-JP') + ' B'

// Same workingDirectory order as dsh-api-session-controller/client/directories
// (a source-only helper, not an entry in the browser module table).
function directory(state, session) {
  return state.projectionsBySession[session]?.values?.workingDirectory ??
    state.byId[session]?.projectionValues?.workingDirectory ?? state.byId[session]?.cwd
}

export const inject = ['slots', 'connection', 'remoteAccess', 'remote', 'remote.workspaceFiles', 'fileActions']

export function apply(ctx) {
  if (ctx.connection.isLoopback !== true) return
  ctx.remoteAccess.whenAccess('workspaceFiles/stat', () =>
    ctx.remoteAccess.whenAccess('workspaceFiles/readBytes', () => {
      const lifetime = new AbortController()
      const style = document.createElement('style')
      style.textContent = css
      document.head.append(style)
      const api = {
        generation: ctx.connection.generation, lifetime: lifetime.signal,
        stat: (...args) => ctx.remote.workspaceFiles.stat(...args),
        readBytes: (...args) => ctx.remote.workspaceFiles.readBytes(...args),
        save: async blob => {
          const url = URL.createObjectURL(blob)
          try {
            return await ctx.fileActions.save({
              name: 'deliverables.zip', mediaType: blob.type, url, read: async () => blob,
            }, ctx.fileActions.canSaveAs ? 'saveAs' : 'download')
          } finally {
            URL.revokeObjectURL(url)
          }
        },
      }
      const drop = ctx.slots.inject(slot, () => ctx.slots.register({
        name: slot, id, inject: () => ({ zipApi: api }),
      }, TurnZip))
      return () => { lifetime.abort(); drop(); style.remove() }
    }))
}

function TurnZip({ turn, sessionId, useSessions, zipApi }) {
  const presented = turn.data.get('deliverables')?.presented
  if (!presented?.length) return null
  return <Chooser session={sessionId} useSessions={useSessions} presented={presented} api={zipApi} />
}

function Chooser({ session, useSessions, presented, api }) {
  const cwd = useSessions(state => directory(state, session))
  const generation = useSyncExternalStore(api.generation.subscribe, api.generation.getSnapshot)
  const [open, setOpen] = useState(false)
  const selection = useMemo(() => {
    try { return offer(presented, cwd, session, api) }
    catch { return null }
  }, [presented, cwd, session, api])
  useLayoutEffect(() => { setOpen(false) }, [selection, generation])
  if (!generation || !cwd) return null
  if (!selection) return <small>提示一覧を確認できません。ZIP は作成できません。</small>
  return <section className="tkzip" aria-label="提示ファイルのZIP">
    {!open
      ? <button type="button" onClick={() => setOpen(true)}>ファイルを選んで ZIP 保存</button>
      : <Panel selection={selection} api={api} generation={generation} onClose={() => setOpen(false)} />}
  </section>
}

function Panel({ selection, api, generation, onClose }) {
  const [selected, setSelected] = useState([])
  const [plan, setPlan] = useState()
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const active = useRef()
  useLayoutEffect(() => () => { active.current?.abort() }, [])
  function choose(number) {
    setMessage('')
    setSelected(previous => previous.includes(number)
      ? previous.filter(n => n !== number) : [...previous, number])
  }

  async function run() {
    if (active.current || api.lifetime.aborted || api.generation.getSnapshot() !== generation) return
    const job = new AbortController()
    const signal = AbortSignal.any([job.signal, api.lifetime])
    active.current = job
    const stop = api.generation.subscribe(() => job.abort())
    setMessage('')
    setBusy('確認中')
    try {
      if (!plan) {
        const next = await selection.inspect(selected, signal)
        signal.throwIfAborted()
        setPlan(next)
        return
      }
      const blob = await plan.build(signal, (i, n) => setBusy('作成中 ' + (i + 1) + ' / ' + n))
      signal.throwIfAborted()
      setBusy('保存中')
      const result = await api.save(blob)
      signal.throwIfAborted()
      setPlan(undefined)
      if (result.status === 'cancelled') {
        setMessage('保存をキャンセルしました')
      } else if (result.status === 'requested' || result.status === 'saved') {
        setSelected([])
        setMessage(result.status === 'saved' ? 'ZIPを保存しました' : 'ZIPのダウンロードを要求しました')
      } else setMessage('保存結果を確認できませんでした')
    } catch (error) {
      setPlan(undefined)
      setMessage(signal.aborted ? '中止しました' : error instanceof ZipProblem
        ? error.message : 'ZIPを作成または保存できませんでした')
    } finally {
      stop()
      active.current = undefined
      setBusy('')
    }
  }

  return <div className="tkzip-panel">
    <header><strong>{plan ? 'ZIP の内容を確認' : 'この回答の提示ファイル'}</strong>
      <button type="button" disabled={busy === '保存中'} onClick={onClose}>閉じる</button></header>
    {plan ? <>
      <p>フォルダ名は含めません。元のファイルは変更しません。</p>
      {plan.entries.map(item => <div className="tkzip-row" key={item.number}>
        <small>提示 {item.number}</small>
        <bdi>{item.name !== item.output && <small>同名のため変更：{item.name} → </small>}{item.output}</bdi>
        <span>{size(item.bytes)}</span>
      </div>)}
      <p>合計 {size(plan.total)}（格納前）・暗号化なし</p>
      <p>現在の内容をそのまま格納します。選んだファイル内の機密情報は検出しません。</p>
    </> : <>
      <p>提示順の番号で選択してください。1件 8 MiB、合計 24 MiB まで。</p>
      {selection.choices.map(item => <label className="tkzip-row" key={item.number}>
        <input type="checkbox" disabled={!!busy || !!item.reason ||
          (selected.length >= MAX_COUNT && !selected.includes(item.number))}
          checked={selected.includes(item.number)} onChange={() => choose(item.number)} />
        <small>提示 {item.number}</small>
        {item.reason ? <span>除外：{item.reason}</span> : <bdi>{item.name}</bdi>}
      </label>)}
    </>}
    <footer>
      <span role="status">{busy || message || (selected.length + ' / ' + MAX_COUNT + ' 件')}</span>
      {busy
        ? busy !== '保存中' && <button type="button" onClick={() => active.current?.abort()}>中止</button>
        : <>
          {plan && <button type="button" onClick={() => setPlan(undefined)}>選び直す</button>}
          <button type="button" className="tkzip-main" disabled={!selected.length} onClick={run}>
            {plan ? 'この内容で ZIP を保存' : '選択を確認'}
          </button>
        </>}
    </footer>
  </div>
}
