import React, { useLayoutEffect, useRef, useState } from 'react'
import { local, Run } from './run.js'

const copy = {
  consent: '今回は、親指と人差し指に同じ大きさのピンクと緑の丸いシールを付けてください。素手では使えません。',
  microphone: '音声設定とマイクの許可を確認しています。',
  ready: 'マイクを解放しました。次はカメラを最長20秒だけ使います。',
  camera: 'カメラの許可を確認しています。',
  align: '色印を離したまま枠に映してください。',
  armed: 'ゆっくりつまみ、録音中と表示されるまで待ってください。',
  starting: 'マイクの準備中です。まだ話さないでください。',
  recording: '録音中です。指を離すと停止します。',
  stopping: '録音を終了しています。',
  recorded: '録音を停止しました。カメラ・マイクを解放しました。',
  recognizing: '端末内の文字起こし結果を待っています。',
  result: '認識結果を確認してください。挿入後も入力欄で編集できます。',
  inserting: '入力位置を確認しています。',
}
const button = { color: 'inherit', font: 'inherit', fontSize: 13, padding: '7px 11px',
  border: '1px solid #8493a577', borderRadius: 9, background: 'transparent', cursor: 'pointer' }

function Guide({ pair }) {
  return <div aria-hidden="true" style={{ position: 'relative', background: '#132136', width: 200,
    height: 150, borderRadius: 12, margin: '0 auto' }}>
    {pair ? [pair.a, pair.b].map(({ x, y, r }, i) =>
      <span key={i} style={{ position: 'absolute', top: y * 1.25, left: (160 - x) * 1.25,
        background: i ? '#45df88' : '#ff5595', width: 2.5 * r, height: 2.5 * r,
        borderRadius: '50%', transform: 'translate(-50%,-50%)' }}/>)
      : <span style={{ position: 'absolute', inset: '40% 0', textAlign: 'center', color: 'white' }}>●　色印を探しています　●</span>}
  </div>
}

function Control({ actions, scope }) {
  const ref = useRef(null)
  const dialog = useRef(null)
  const [ui, show] = useState(null)
  const close = () => {
    ref.current?.dispose()
    ref.current = null
    show(null)
  }
  const shown = !!ui
  useLayoutEffect(() => {
    if (!shown) return
    const element = dialog.current
    if (!element?.showModal) { close(); return }
    element.showModal()
    const reset = scope.on('connection/reset', close)
    return () => {
      reset()
      ref.current?.dispose()
      ref.current = null
      element.close()
    }
  }, [shown, scope])
  if (!ui) return <button type="button" style={{ ...button, display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 6px', whiteSpace: 'nowrap' }}
    aria-label="ピンチ録音（色印）" title="ピンチ録音（色印）"
    onMouseDown={e => e.preventDefault()} onClick={event => {
      if (!event.isTrusted || ref.current || !local(scope.remote) || !document.hasFocus()) return
      const run = new Run(scope.remote, actions, next => {
        if (ref.current === run) next.phase === 'done' ? close() : show(next)
      })
      ref.current = run
      show({ phase: 'consent' })
    }}><span aria-hidden="true" style={{ color: '#d5487f', fontSize: 11 }}>●<span style={{ color: '#1b9554' }}>●</span></span>ピンチ</button>

  const { phase, policy, left, pair } = ui
  const active = ['align', 'armed', 'starting', 'recording'].includes(phase)
  const recordingClock = phase === 'starting' || phase === 'recording'
  return <dialog ref={dialog} aria-label="今回だけのピンチ録音" onCancel={e => { e.preventDefault(); close() }}
    onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); close() } }}
    style={{ color: 'inherit', background: 'var(--dsw-alias-bg-body, Canvas)', border: '1px solid #8191a777',
      borderRadius: 18, margin: 'auto', padding: 22, width: 'min(420px, 90vw)', boxSizing: 'border-box',
      fontSize: 14, lineHeight: 1.6, overflowWrap: 'anywhere', boxShadow: '0 18px 65px #1115' }}>
    <div style={{ display: 'grid', gap: 12 }}>
      <strong style={{ fontSize: 17 }}>ピンチ録音 · 今回の1回だけ</strong>
      <div role="status">{ui.message ?? copy[phase]}</div>
      {phase === 'consent' && <>
        <div>カメラは色印の検出だけに使い、映像を保存・送信しません。つまむと録音、離すと停止。録音は指示するまでブラウザー内に置きます。</div>
        <label><input type="checkbox" checked={!!ui.local}
          onChange={e => show({ ...ui, local: e.target.checked })}/> 同じ端末の DSH に直接接続しています。転送やトンネルは使っていません。</label>
      </>}
      {policy && phase !== 'error' && <small>端末内 SenseVoice · {policy.language} · 録音は最長{policy.seconds}秒</small>}
      {active && <>
        <Guide pair={pair}/>
        <div>カメラ使用中 {phase === 'recording' && '· マイク使用中'} {left !== undefined &&
          (recordingClock ? '· 録音上限まで' + Math.min(left, policy.seconds) : '· カメラは残り' + left) + '秒'}</div>
      </>}
      {phase === 'recorded' && <div>「端末内で文字起こし」を押すと、{ui.duration}秒の録音をブラウザーから同じ端末の DSH Host（{location.host}）へ1回渡します。選べる時間は最長20秒です。</div>}
      {phase === 'result' && <output style={{ whiteSpace: 'pre-wrap', maxHeight: '25vh', overflow: 'auto',
        padding: 10, borderRadius: 8, background: '#8191a720' }}>{ui.text}</output>}
      <small>目印を見失った場合や時間切れは、この画面の保留内容を破棄します。会話には送信しません。
        {['recorded', 'recognizing', 'result', 'inserting', 'error'].includes(phase) && 'DSH Host に渡した音声は、取り消しても回収できません。'}</small>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <button type="button" style={button} onClick={close}>閉じて破棄</button>
        {[
          ['consent', 'マイクだけ許可する', 'microphone'],
          ['ready', 'カメラを許可して待機', 'cameraOn'],
          ['recorded', '端末内で文字起こし', 'recognize'],
          ['result', '草稿に挿入', 'insert'],
        ].map(([state, title, method]) => phase !== state ? null :
          <button key={state} type="button" disabled={state === 'consent' && !ui.local}
            style={{ ...button, background: '#155c64', color: '#fff', opacity: state === 'consent' && !ui.local ? .5 : 1 }}
            onClick={event => { if (event.isTrusted) void ref.current?.[method]() }}>{title}</button>)}
      </div>
    </div>
  </dialog>
}

export const inject = []
export function apply(ctx) {
  ctx.inject(['remote', 'remote.speech', 'slots'], scope => {
    function Dock({ sessionId, useSession, useInput, inputActions, useSessions, usePanelInfo, useAccess }) {
      const session = useSession(s => s)
      const phase = useInput(s => s.phase)
      const rev = useInput(s => s.draftRev)
      const main = useSessions(s => (s.byId[sessionId]?.retainedBy.mainView ?? 0) > 0)
      const visible = usePanelInfo(p => p.activePanelId === null)
      const allowed = useAccess('speech/transcribe')
      const writable = useAccess('session/prompt')
      if (!allowed || !writable || !main || !visible || !local(scope.remote)
        || session.sessionId !== sessionId || session.removed || session.running || session.subagent
        || session.openState !== 'open' || phase !== 'plain') return null
      return <Control key={sessionId + ':' + rev} actions={inputActions} scope={scope}/>
    }
    // The official InputBar hides this list while its microphone is active.
    const name = 'conversation.input.left'
    scope.slots.inject(name, () => scope.slots.register({ name, id: 'tobkiri-pinch-dictation', order: 268 }, Dock))
  })
}
