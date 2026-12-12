import React, { useEffect, useMemo, useRef, useState } from 'react'
import { edit, matches, maxCaption, maxClips, newProject, sequence, stamp, webVtt } from './project.js'
import { download, inspect, readProject } from './files.js'
import style from './timeline.css'

const id = 'tobkiri-video-timeline'
export const inject = []
export function apply(ctx) {
  // A new page, not a claimant for the standard file-preview address.
  ctx.inject(['slots', 'sidebarRightTabs'], scope => {
    scope.effect(() => scope.sidebarRightTabs.register({
      id, kind: id, priority: 'extension', keepMounted: true, title: () => '動画編集',
      guide: [{ id: 'edit', order: 62, title: () => '動画編集', description: () => '手元の動画を分割し、字幕を作る' }],
    }), id + ':type')
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () =>
      scope.slots.register({ name: 'sidebar.right.pane.tab', key: id }, Tab)), id + ':body')
  })
}

function Tab({ sessionId, useTabInfo }) {
  const { tab } = useTabInfo()
  return <Editor key={JSON.stringify([sessionId, tab.id])} visible={tab.visible} signal={tab.signal}/>
}

function Picker({ label, accept, onPick }) {
  const field = useRef(null)
  return <>
    <button onClick={() => field.current.click()}>{label}</button>
    <input hidden type="file" ref={field} aria-label={label} accept={accept} onChange={e => {
      const [file] = e.target.files
      e.target.value = ''
      if (file) onPick(file)
    }}/>
  </>
}

function Editor({ visible, signal }) {
  const [project, setProject] = useState(null)
  const [media, attach] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, report] = useState('')
  const [closing, confirmClose] = useState(false)
  const pending = useRef(null)
  function clear() {
    pending.current?.abort()
    pending.current = null
    attach(null)
    setProject(null)
    setBusy(false)
    report('')
    confirmClose(false)
  }
  useEffect(() => {
    signal.addEventListener('abort', clear)
    return () => {
      signal.removeEventListener('abort', clear)
      pending.current?.abort()
    }
  }, [signal])

  async function load(file, json) {
    if (signal.aborted || pending.current) return
    const job = new AbortController()
    pending.current = job
    setBusy(true)
    report('')
    try {
      if (json) {
        const restored = await readProject(file)
        if (!job.signal.aborted) setProject(restored)
      } else {
        const result = await inspect(file, job.signal)
        if (job.signal.aborted) return
        if (project && !matches(project, result.media)) {
          report('元の動画と内容または長さが異なります。別の動画は接続しません。')
          return
        }
        if (!project) setProject(newProject(result.media))
        attach(result.local)
      }
    } catch {
      if (!job.signal.aborted) report(json ? 'この編集JSONは開けません。形式と版を確認してください。'
        : 'この動画は開けません。長さ・容量・形式とブラウザの対応状況を確認してください。')
    } finally {
      if (pending.current === job) { pending.current = null; setBusy(false) }
    }
  }
  return <section className="tv-editor" lang="ja" aria-label="動画タイムライン">
    <style>{style}</style>
    <header><strong>動画編集</strong><small>ローカルのみ</small>
      {project && !closing && <button onClick={() => confirmClose(true)}>閉じる</button>}
    </header>
    {closing && <div role="group" aria-label="編集を終了">
      <p>未保存の編集は失われます。残すには戻って編集JSONを保存してください。</p>
      <button onClick={() => confirmClose(false)}>編集に戻る</button>
      <button onClick={clear}>破棄して閉じる</button>
    </div>}
    <div className="tv-work" hidden={closing}>
      {error && <p role="alert">{error}</p>}
      {!media && <div className="tv-start">
        {project ? <p role="status">元の動画が未接続です。同じ動画を選択してください。<br/>
          照合番号 {project.media.sha256.slice(0, 12)} ・ {stamp(project.media.durationMs)}</p>
          : <p>短い動画を1本選ぶか、保存した編集JSONを開いてください。</p>}
        {busy ? <p role="status">読み込み中…</p> : <div className="tv-controls">
          <Picker label={project ? '元の動画を接続' : '動画を選択'} accept="video/webm,video/mp4" onPick={f => load(f, false)}/>
          {!project && <Picker label="編集JSONを開く" accept=".json,application/json" onPick={f => load(f, true)}/>}
        </div>}
        <small>WebM / MP4 ・ 64 MiB、15分まで。素材は端末から送信しません。</small>
      </div>}
      {project && <Timeline {...{ project, setProject, media, report }} visible={visible && !closing}/>}
    </div>
    <small>保存は編集JSONと字幕VTTのみ。動画の書き出し（MP4）には対応していません。</small>
  </section>
}

function Timeline({ project, setProject, media, visible, report }) {
  const video = useRef(null)
  const [url, bind] = useState('')
  const [head, seek] = useState(0)
  const [playing, play] = useState(false)
  const [undo, remember] = useState([])
  const typing = useRef(false)
  const strip = useRef(null)
  const clips = useMemo(() => sequence(project), [project])
  const total = clips.at(-1).end
  const current = clips.find(c => head < c.end)
  const sourceMs = current.inMs + head - current.start
  const canCut = sourceMs > current.inMs && !playing

  useEffect(() => {
    if (!media) return
    const src = URL.createObjectURL(media)
    bind(src)
    return () => URL.revokeObjectURL(src)
  }, [media])
  useEffect(() => { if (!visible) play(false) }, [visible])
  useEffect(() => {
    const list = strip.current
    const selected = list?.querySelector('[aria-pressed=true]')
    if (!visible || !selected) return
    const delta = selected.getBoundingClientRect().left - list.getBoundingClientRect().left
    if (delta < 0) list.scrollLeft += delta
    if (delta + selected.offsetWidth > list.clientWidth) list.scrollLeft += delta + selected.offsetWidth - list.clientWidth
  }, [current.index, visible])
  useEffect(() => {
    if (!playing && video.current?.readyState) video.current.currentTime = sourceMs / 1000
  }, [sourceMs, playing])
  // Start at the selected source offset only on play or clip transition.
  // While playing, media time drives the output playhead, not vice versa.
  useEffect(() => {
    const player = video.current
    if (!url || !player || !playing || !visible) return
    let alive = true
    let frame
    const tick = () => {
      if (!alive) return
      const ms = Math.floor(player.currentTime * 1000)
      if (!player.seeking && (ms >= current.outMs || player.ended)) {
        if (current.end < total) seek(current.end)
        else { play(false); seek(total - 1) }
        return
      }
      if (!player.seeking && ms >= current.inMs) seek(current.start + ms - current.inMs)
      frame = requestAnimationFrame(tick)
    }
    player.currentTime = sourceMs / 1000
    player.play().then(() => { if (alive) frame = requestAnimationFrame(tick) }, () => {
      if (alive) { play(false); report('この環境では動画を再生できません。') }
    })
    return () => { alive = false; cancelAnimationFrame(frame); player.pause() }
  }, [url, current, playing, visible])

  function change(action) {
    const next = edit(project, current.index, action, sourceMs)
    const index = current.index + ({ left: -1, right: 1, split: 1 }[action] ?? 0)
    remember([...undo.slice(-19), { project, head }])
    setProject(next)
    seek(sequence(next)[index].start)
  }
  function jump(value) {
    play(false)
    seek(Math.max(0, Math.min(total - 1, Math.trunc(Number(value) || 0))))
  }
  return <>
    {url && <div className="tv-preview">
      <video ref={video} src={url} playsInline preload="auto" aria-label="素材プレビュー"
        onLoadedMetadata={e => { e.currentTarget.currentTime = sourceMs / 1000 }}
        onError={() => { play(false); report('動画のデコードに失敗しました。') }}/>
      {current.caption && <span>{current.caption}</span>}
    </div>}
    <div className="tv-controls">
      <button className="tv-accent" disabled={!url} onClick={() => {
        if (head === total - 1) seek(0)
        play(!playing)
      }}>{playing ? '一時停止' : '再生'}</button>
      <output>{stamp(head)} / {stamp(total)}</output>
    </div>
    <div className="tv-clips" aria-label="クリップ順" role="group" ref={strip}>
      {clips.map(c => <button key={c.index} aria-pressed={current === c}
        style={{ flexGrow: (c.end - c.start) / total }} onClick={() => jump(c.start)}
        aria-label={'クリップ' + (c.index + 1) + ' ' + stamp(c.start) + 'から'}>
        <b>{String(c.index + 1).padStart(2, '0')}</b>
        <span>{c.caption || ((c.end - c.start) / 1000).toFixed(2) + '秒'}</span>
      </button>)}
    </div>
    <input type="range" aria-label="再生位置" min="0" max={total - 1} value={head}
      aria-valuetext={stamp(head)} onChange={e => jump(e.target.value)}/>
    <div className="tv-controls">
      <label>位置 (ms) <input type="number" min="0" max={total - 1} value={head} onChange={e => jump(e.target.value)}/></label>
      <button disabled={!canCut || clips.length >= maxClips} onClick={() => change('split')}>ここで分割</button>
      <button disabled={playing || !undo.length} onClick={() => {
        const last = undo.at(-1)
        setProject(last.project)
        seek(last.head)
        remember(undo.slice(0, -1))
      }}>元に戻す</button>
    </div>
    <div className="tv-edit">
      <b>クリップ {current.index + 1} / {clips.length}</b>
      <small>素材 {stamp(current.inMs)} 〜 {stamp(current.outMs)}</small>
      <div className="tv-controls">
        <button disabled={!canCut} onClick={() => change('trim-start')}>ここを開始に</button>
        <button disabled={!canCut} onClick={() => change('trim-end')}>ここを終了に</button>
        <button disabled={playing || current.index === 0} onClick={() => change('left')}>前へ</button>
        <button disabled={playing || current.index === clips.length - 1} onClick={() => change('right')}>後へ</button>
      </div>
      <label>この区間の字幕<input type="text" disabled={playing} maxLength={maxCaption} onBlur={() => { typing.current = false }}
        value={current.caption} placeholder="空欄は字幕なし" onChange={e => {
          if (!typing.current) { remember([...undo.slice(-19), { project, head }]); typing.current = true }
          const text = e.target.value.replace(/[\x00-\x1f\x7f]/g, ' ')
          setProject(edit(project, current.index, 'caption', text))
        }}/></label>
    </div>
    <div className="tv-controls">
      <button onClick={() => download('timeline.json', JSON.stringify(project, null, 2), 'application/json')}>編集JSONを保存</button>
      <button disabled={!clips.some(c => c.caption.trim())}
        onClick={() => download('timeline.vtt', webVtt(project), 'text/vtt')}>字幕VTTを保存</button>
    </div>
    <small>編集JSONには字幕と素材の照合情報が含まれます。素材自体は含まれません。</small>
  </>
}
