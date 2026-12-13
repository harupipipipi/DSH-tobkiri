import React, { useLayoutEffect, useRef, useState } from 'react'
import { Take, formats, limit } from './capture.js'
import { filename } from './artifact.js'

const style = `
.twrec{color-scheme:light;box-sizing:border-box;position:fixed;margin:auto;inset:0;padding:0;max-width:calc(100vw - 24px);width:510px;max-height:calc(100dvh - 32px);background:#fcfcfa;color:#14283c;border:none;box-shadow:0 24px 70px #07152542;border-radius:18px;font:14px/1.6 system-ui,sans-serif;overflow:auto}
.twrec::backdrop{background:#0b1c305c}
.twrec section{display:grid;gap:14px;margin:0;padding:20px 22px}
.twrec header,.twrec footer{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.twrec header strong{font-size:19px;letter-spacing:-.02em;flex:1}
.twrec header span{color:#216459;font-weight:600}
.twrec video{max-height:26vh;width:100%;aspect-ratio:16/9;object-fit:contain;background:#0f1c2a;border-radius:10px;display:block}
.twrec p{margin:0;line-height:1.6;color:#41566a;font-size:13px}
.twrec bdi{overflow-wrap:anywhere;white-space:normal;font-size:13px}
.twrec dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:5px 14px;margin:0;background:#edf1f2;border-radius:10px;padding:12px}
.twrec dt{color:#41566a;font-size:13px}
.twrec dd{margin:0;font-weight:600}
.twrec button{border-radius:9px;background:transparent;border:1px solid #c4cdd4;padding:7px 12px;font:inherit;font-weight:550;color:#17344c;cursor:pointer}
.twrec button:hover{filter:brightness(.92)}
.twrec button:focus-visible{outline:3px solid #7fbcfa;outline-offset:2px}
.twrec button:disabled{opacity:.5;cursor:not-allowed}
.twrec button[data-primary]{background:#146456;color:white;border-color:transparent}
.twrec [data-alert]{color:#ad2b29;font-weight:600}
.twrec button[data-stop]{background:#b52f36;color:white;border:none}
.twrec footer{padding:14px 22px;background:#fcfcfa;position:sticky;bottom:0;border-top:1px solid #dde3e5}
.twrec footer button:last-child{margin-left:auto}
`
const messages = {
  new: 'まず端末内の専用フォルダーを選びます。録画を確認して「保存」を押すまで書き込みません。',
  picking: 'ブラウザーで保存先を選んでください。',
  folder: '共有の選択画面でウィンドウを1つ選んでください。タブや画面全体は録画できません。',
  choosing: '共有するウィンドウを選んでください。',
  preview: '選んだ映像を表示中。対象・音声・保存先を確認し、共有開始から60秒が経つ前に録画を開始してください。',
  asking: 'マイクの許可を確認しています。候補の確認用入力は録音しません。',
  select: '使うマイクを選びます。この入力が失われた場合は録画を取り消します。',
  acquiring: '選んだマイクを確認しています。',
  starting: '開始の確認中…',
  stopping: '収録を止めています…',
  verifying: '録画データを再生確認しています…',
  review: '再生確認済み。まだ保存していません。保存後の自動送信はありません。',
  saving: '書き込みと再読込を確認中です。閉じると結果を確認できません。',
  saved: '保存したファイルの内容と再生を確認しました。',
  unsupported: 'この環境では録画できません。対応するPC版Chromeを使用してください。',
  noFolder: '保存先の選択が取り消されたか、書き込みの許可を確認できませんでした。',
  noWindow: '選択の取消、または音声なしの単一ウィンドウを確認できません。共有を終了しました。',
  noMic: '指定したマイクの許可または入力を確認できません。音声なしには切り替えません。',
  cannotStart: '録画を開始できませんでした。共有と入力を終了しました。',
  interrupted: '期限・接続・共有または入力の変化で中断しました。録画を保存していません。',
  limit: '容量上限で中断しました。不完全な動画は保存しません。',
  unplayable: '映像または選択したマイクの音声を確認できません。保存できません。',
  full: '空き容量不足です。保存は完了していません。空のファイルが残る場合があります。',
  failed: '書き込みができません。保存先や容量を確認してください。空のファイルが残る場合があります。',
  unknown: '保存結果は不明です。表示した場所のファイルを確認してください。再書き込みはしません。',
  uncertain: '保存結果は不明です。選んだフォルダーを確認してください。',
}
const supported = () => navigator.mediaDevices?.getDisplayMedia && window.showDirectoryPicker
  && HTMLVideoElement.prototype.requestVideoFrameCallback && HTMLMediaElement.prototype.captureStream
  && window.MediaRecorder?.isTypeSupported(formats[0])
const trusted = action => event => { if (event.isTrusted) action() }

function Video({ take, screen, data }) {
  const ref = useRef()
  useLayoutEffect(() => {
    const video = ref.current
    const url = data && URL.createObjectURL(data)
    if (screen) {
      video.srcObject = screen
      video.play().catch(() => { if (video.srcObject === screen) take.interrupt() })
    } else if (url) video.src = url
    return () => {
      video.pause()
      video.srcObject = null
      video.removeAttribute('src')
      video.load()
      if (url) URL.revokeObjectURL(url)
    }
  }, [screen, data, take])
  return <video ref={ref} playsInline muted controls={!!data} controlsList="nodownload noremoteplayback"
    disableRemotePlayback disablePictureInPicture draggable={false}
    onLoadedData={() => { if (screen) take.frame(screen) }}/>
}

function Dialog({ authorized, close }) {
  const ref = useRef()
  const action = useRef()
  const [view, render] = useState({ phase: supported() ? 'new' : 'unsupported' })
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    if (!supported()) return () => dialog.close()
    let alive = true
    const current = action.current = new Take(
      () => alive && dialog.open && document.visibilityState === 'visible' && authorized(),
      value => { if (alive) render(value) })
    const interrupt = () => current.interrupt()
    const visibility = () => { if (document.visibilityState !== 'visible') interrupt() }
    window.addEventListener('pagehide', interrupt)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      alive = false
      current.finish('cancel')
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', interrupt)
      dialog.close()
    }
  }, [authorized])

  const take = action.current
  const { phase, screen, title, folder, name, mic, data } = view
  const recording = phase === 'recording'
  const confirm = phase === 'preview'
  const cancel = () => { action.current?.finish('cancel'); close() }
  return <dialog className="twrec" ref={ref} aria-label="ウィンドウ録画" onCancel={event => {
    event.preventDefault()
    if (phase !== 'saving') cancel()
  }}>
    <style>{style}</style>
    <section>
      <header><strong>ウィンドウ録画</strong>
        {recording ? <span data-alert>● 録画中　{view.elapsed} / {limit} 秒</span> : <span>ローカルのみ</span>}</header>
      {(screen || data) && <Video screen={screen} data={data} take={take}/>}
      <div role="status">{confirm && !view.frame ? '映像を読み込んでいます。表示されるまで録画は開始できません。'
        : messages[phase] ?? (recording ? '完了するには上限前に停止してください。' : '')}</div>
      {folder && <dl>
        {(title || phase === 'folder' || phase === 'choosing') && <>
          <dt>対象</dt><dd><bdi>{title ?? '未選択'}</bdi></dd>
          <dt>音声</dt><dd><bdi>{mic ?? (['asking', 'select', 'acquiring'].includes(phase) ? '選択中' : 'なし')}</bdi></dd>
        </>}
        <dt>保存先</dt><dd><bdi>{folder} / {name} / {filename}</bdi></dd>
        {data && <><dt>{phase === 'saved' ? '保存ファイルのサイズ' : '元の録画サイズ'}</dt>
          <dd>{data.size < 1024 ? `${data.size} B` : `${(data.size / 1024).toFixed(0)} KiB`}</dd></>}
      </dl>}
      {phase === 'select' && view.choices.map((name, i) =>
        <button type="button" key={i} onClick={trusted(() => take.microphone(i))}><bdi>{name}</bdi></button>)}
      {!data && !['saved', 'failed', 'full', 'uncertain', 'unknown'].includes(phase) && <p>WebM · 30秒未満 / 最大16 MiB · システム音声なし<br/>
        ウィンドウを選ぶとプレビュー用の共有が始まります。タブを隠すと中断します。同期フォルダーや共有ドライブは選ばないでください。</p>}
    </section>
    <footer>
      {phase === 'new' && <button type="button" data-primary onClick={trusted(() => action.current.folder())}>保存先を選ぶ</button>}
      {phase === 'folder' && <button type="button" data-primary onClick={trusted(() => take.display())}>ウィンドウを選ぶ</button>}
      {confirm && <button type="button" data-primary disabled={!view.frame} onClick={trusted(() => take.start())}>確認して録画開始</button>}
      {confirm && !mic && <button type="button" onClick={trusted(() => take.microphones())}>マイクを許可・選択</button>}
      {recording && <button type="button" data-stop onClick={trusted(() => take.stop())}>停止して確認</button>}
      {phase === 'review' && <button type="button" data-primary onClick={trusted(() => take.save())}>保存</button>}
      <button type="button" disabled={phase === 'saving'} onClick={cancel}>{recording || screen || ['stopping', 'verifying', 'review'].includes(phase) ? '取り消して破棄' : '閉じる'}</button>
    </footer>
  </dialog>
}

export const inject = []
export function apply(ctx) {
  const baseline = globalThis.__DSH_REMOTE_ACCESS__
  const owner = () => window.top === window && window.isSecureContext
    && ['127.0.0.1', '[::1]'].includes(location.hostname) && globalThis.__DSH_REMOTE_ACCESS__ === baseline
    && baseline?.type === 'baseline' && baseline.owner === true
  if (!owner()) return
  ctx.inject(['slots', 'connection', 'remote'], scope => {
    const authorized = () => owner() && scope.connection.isLoopback === true && scope.remote.$host.isLoopback === true
      && scope.connection.interactions === 'answer' && scope.connection.state.getSnapshot() === 'connected'
      && scope.connection.generation.getSnapshot()?.id === 1
    function Entry({ sessionId }) {
      const [open, show] = useState(false)
      return <>
        <button type="button" title="ウィンドウ録画" aria-label="ウィンドウ録画" style={{
          background: 'transparent', border: 'none', padding: '4px 6px', color: 'inherit', cursor: 'pointer',
        }} onClick={trusted(() => { if (authorized()) show(true) })}>
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
            <rect x="2.5" y="4" width="19" height="14.5" rx="2"/><circle cx="12" cy="11" r="3" fill="currentColor"/>
            <path d="M8 21h8"/>
          </svg>
        </button>
        {open && <Dialog key={sessionId} authorized={authorized} close={() => show(false)}/>}
      </>
    }
    const name = 'conversation.input.left'
    scope.slots.inject(name, () => scope.slots.register({ name, id: 'tobkiri-window-recorder', order: 102 }, Entry))
  })
}
