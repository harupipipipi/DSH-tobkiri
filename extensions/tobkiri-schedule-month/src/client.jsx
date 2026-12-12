import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Temporal } from '@js-temporal/polyfill'
import { choices, projectMonth } from './month.js'
import style from './month.css'

const ID = 'tobkiri-schedule-month'
const label = d => d.year + '年' + d.month + '月' + d.day + '日'
const weekdays = [...'日月火水木金土']
const directions = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }

function Icon({ size }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
    <rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4m8-4v4M8 14h2m4 0h2M8 17h2"/>
  </svg>
}

// Wait below the entry: a profile without Schedule must still boot.
export const inject = []
export function apply(ctx) {
  ctx.inject(['slots', 'remote', 'remote.schedule', 'remoteAccess', 'layout'], scope => {
    scope.remoteAccess.whenAccess('schedule/catalog', function* () {
      const api = {
        read: () => scope.remote.schedule.catalog(),
        create: request => scope.remote.schedule.create(request),
        watch: (changed, reset) => {
          const offChange = scope.remote.$on('schedule/changed', changed)
          const offReset = scope.on('connection/reset', reset)
          return () => { offChange(); offReset() }
        },
        openList: () => scope.layout.selectPanel('schedules'),
      }
      yield scope.slots.inject('main', () => scope.slots.register({
        name: 'main', key: ID,
        inject: () => ({ api, hasList: scope.slots.entries('main').some(e => e.options.key === 'schedules') }),
      }, Calendar))
      yield scope.slots.inject('sidebar.panellist', () => scope.slots.register({
        name: 'sidebar.panellist', id: ID, order: 11, label: () => '予定カレンダー',
      }, Icon))
    })
  })
}

function useCatalog(api) {
  const [state, set] = useState({ status: 'loading', rows: [] })
  const revision = useRef(0)
  const refresh = useCallback(async () => {
    const current = ++revision.current
    try {
      const result = await api.read()
      if (!result.ok || !Array.isArray(result.value)) throw Error()
      if (revision.current === current) set({ status: 'ready', rows: result.value })
    } catch {
      if (revision.current === current) set({ status: 'error', rows: [] })
    }
  }, [api])
  useEffect(() => {
    const unsubscribe = api.watch(refresh, () => {
      set({ status: 'loading', rows: [] })
      refresh()
    })
    refresh()
    return () => { ++revision.current; unsubscribe() }
  }, [api, refresh])
  return [state, refresh]
}

function DayGrid({ cursor, selected, today, projection, ready, disabled, move, pick }) {
  const focus = useRef(null)
  const navigating = useRef(false)
  useEffect(() => {
    if (navigating.current) focus.current?.focus()
    navigating.current = false
  }, [cursor])
  const first = cursor.with({ day: 1 })
  const offset = first.dayOfWeek % 7
  const weeks = Math.ceil((offset + first.daysInMonth) / 7)
  function cell(n) {
    if (n < 1 || n > first.daysInMonth) return <span key={n} role="gridcell" aria-disabled="true"/>
    const day = first.with({ day: n })
    const rows = projection.days.get(day.toString()) ?? []
    const current = day.equals(today), active = day.equals(selected), tab = day.equals(cursor)
    const summary = !ready ? '予定未確認' : rows.length ? '予定' + rows.length + '件'
      : projection.partial ? '一部予定未確認' : '予定なし'
    return <button key={n} type="button" role="gridcell" ref={tab ? focus : null} tabIndex={tab ? 0 : -1}
      disabled={disabled} aria-current={current ? 'date' : undefined} aria-selected={active}
      aria-label={[label(day), current && '今日', active && '選択中', summary].filter(Boolean).join('、')}
      onClick={() => pick(day)} onKeyDown={event => {
        const delta = directions[event.key]
        if (!delta) return
        event.preventDefault()
        navigating.current = true
        move(day.add({ days: delta }))
      }}>
      <span>{n}</span>
      {!!rows.length && <small>{rows.length}</small>}
    </button>
  }
  return <div role="grid" aria-label={first.year + '年' + first.month + '月の予定'}>
    <div role="row">{weekdays.map(w => <span role="columnheader" key={w}>{w}</span>)}</div>
    {Array.from({ length: weeks }, (_, w) =>
      <div role="row" key={w}>{weekdays.map((_, i) => cell(w * 7 + i + 1 - offset))}</div>)}
  </div>
}

function Create({ date, zone, api, close, refresh }) {
  const [title, setTitle] = useState('')
  const [prompt, setPrompt] = useState('')
  const [time, setTime] = useState('')
  const [choice, choose] = useState('')
  const [review, setReview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const pending = useRef(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const options = choices(date, time, zone)
  const instant = options.length === 1 ? options[0] : options.find(o => o.at === choice)
  const past = instant && Date.parse(instant.at) <= Date.now()
  const valid = !!(instant && !past && title.trim() && prompt.trim())
  async function confirm() {
    if (!review || !instant || pending.current) return
    if (Date.parse(instant.at) <= Date.now()) { setReview(false); return }
    if (!valid) return
    pending.current = true
    setBusy(true)
    let result
    try {
      result = await api.create({ title: title.trim(), prompt: prompt.trim(),
        target: { kind: 'new_once' }, timing: { kind: 'at', at: instant.at } })
    } catch { /* An interrupted acknowledgement is not proof of failure. */ }
    if (!alive.current) return
    if (result?.ok) { close('作成しました'); refresh(); return }
    if (result?.error?.code === 'schedule/input-invalid') {
      pending.current = false
      setBusy(false)
      setReview(false)
      setFailure('時刻や入力を確認してください。')
    } else {
      setBusy(false)
      setFailure('作成結果を確認できません。再作成の前に一覧を確認してください。')
      refresh()
    }
  }
  return <div className="tm-form" onKeyDown={e => {
    if (e.key === 'Escape' && !busy) { e.stopPropagation(); close() }
  }}>
    <strong>{label(date)}・1回のみ</strong>
    {!review ? <>
      <label>予定名<input autoFocus maxLength={120} value={title} onChange={e => setTitle(e.target.value)}/></label>
      <label>実行する指示<textarea rows="3" value={prompt} onChange={e => setPrompt(e.target.value)}/></label>
      <label>時刻（{zone}）<input type="time" value={time} onChange={e => { setTime(e.target.value); choose('') }}/></label>
      {time && !options.length && <p role="alert">この時刻は時差の切替で存在しません。</p>}
      {options.length > 1 && <fieldset><legend>同じ時刻が2回あります</legend>
        {options.map((o, i) => <label key={o.at}>
          <input type="radio" name="tm-fold" checked={choice === o.at} onChange={() => choose(o.at)}/>
          {i + 1}回目（UTC{o.offset}）</label>)}</fieldset>}
      {past && <p role="alert">未来の日時を選択してください。</p>}
      <button className="primary" disabled={!valid} onClick={() => { setFailure(''); setReview(true) }}>内容を確認</button>
    </> : <>
      <b>{title}</b><p>{prompt}</p>
      <span>{time}（{zone} UTC{instant.offset}）</span>
      <small>固定時刻 {instant.at} に既定のワークスペースの新規会話へ指示を送ります。</small>
      {!failure && <>
        <button className="primary" disabled={busy} onClick={confirm}>{busy ? '作成中' : 'この内容で作成'}</button>
        <button disabled={busy} onClick={() => setReview(false)}>修正</button>
      </>}
    </>}
    {failure && <p role="alert">{failure}</p>}
    <button disabled={busy} onClick={() => close()}>閉じる</button>
  </div>
}

function Calendar({ api, hasList, useRemoteAccess }) {
  const canCreate = useRemoteAccess('schedule/create')
  const [catalog, refresh] = useCatalog(api)
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const [today, setToday] = useState(() => Temporal.Now.plainDateISO(zone))
  const [cursor, move] = useState(today)
  const [selected, select] = useState(today)
  const [detail, show] = useState(null)
  const [adding, add] = useState(false)
  const [notice, notify] = useState('')
  const trigger = useRef(null)
  const ready = catalog.status === 'ready'
  const month = cursor.toPlainYearMonth().toString()
  const view = useMemo(() => projectMonth(catalog.rows, month, zone), [catalog.rows, month, zone])
  const sameMonth = selected.toPlainYearMonth().toString() === month
  const rows = sameMonth ? view.days.get(selected.toString()) ?? [] : []
  const hours = selected.toZonedDateTime(zone).hoursInDay
  useEffect(() => {
    const tick = setInterval(() => setToday(Temporal.Now.plainDateISO(zone)), 60000)
    return () => clearInterval(tick)
  }, [zone])
  useEffect(() => {
    if (!ready || !canCreate) add(false)
    if (!ready) { show(null); notify('') }
  }, [canCreate, ready])
  function pick(day) { move(day); select(day); show(null); notify('') }
  function close(message = '') {
    add(false)
    notify(message)
    requestAnimationFrame(() => trigger.current?.focus())
  }
  return <section className="tobkiri-month" lang="ja" aria-label="予定カレンダー">
    <style>{style}</style>
    <div className="tm-content">
      <header><h1>予定カレンダー</h1><small>{zone}</small>
        {hasList && <button disabled={adding} onClick={api.openList}>予定一覧</button>}
        <button disabled={adding} onClick={refresh}>更新</button>
      </header>
      <div className="tm-body">
        <div>
          <nav aria-label="表示月">
            <h2 aria-live="polite">{cursor.year}年{cursor.month}月</h2>
            <button disabled={adding} aria-label="前の月" onClick={() => pick(cursor.subtract({ months: 1 }))}>‹</button>
            <button disabled={adding} onClick={() => pick(today)}>今日</button>
            <button disabled={adding} aria-label="次の月" onClick={() => pick(cursor.add({ months: 1 }))}>›</button>
          </nav>
          <DayGrid {...{ cursor, selected, today, projection: view, ready, disabled: adding, move, pick }}/>
          {ready && <small>有効 {catalog.rows.filter(t => t.status === 'active').length} ・
            休止 {catalog.rows.filter(t => t.status === 'paused').length} ・
            終了 {catalog.rows.filter(t => t.status === 'ended').length}　有効な予定の、その日最初の時刻を表示。</small>}
          {view.partial > 0 && <p role="alert">{view.partial}件の繰り返しをすべて計算できません。予定一覧を確認してください。</p>}
        </div>
        <aside aria-label="日付の詳細">
          {!ready ? <p role="status">{catalog.status === 'error' ? '読み込めません。更新をお試しください。' : '読込中…'}</p>
            : !sameMonth ? <p>日付を選択してください。</p>
              : adding && canCreate ? <Create key={zone} date={selected} {...{ zone, api, close, refresh }}/>
                : <>
                  <h2>{label(selected)}</h2>
                  {hours !== 24 && <small>{hours < 24 ? '時差の切替で存在しない時刻があります。' : '時差の切替で2回現れる時刻があります。'}</small>}
                  {notice && <p role="status">{notice}</p>}
                  {!rows.length && <p>{view.partial ? '確認できた予定はありません' : '予定なし'}</p>}
                  {rows.map(({ task, at, clock, offset, committed }) =>
                    <div key={task.id} className="tm-task">
                      <button aria-expanded={detail === task.id} onClick={() => {
                        if (detail !== task.id) refresh()
                        show(detail === task.id ? null : task.id)
                      }}><b>{clock}{hours > 24 && ' UTC' + offset}</b> {task.title}</button>
                      {detail === task.id && <>
                        <small>{committed ? '次回' : '繰り返しの予測'} ・ UTC{offset} ・ {task.kind}</small>
                        <p>{task.prompt}</p>
                        <small>{new Date(at).toISOString()}{task.executionActive ? ' ・ 実行中または待機中' : ''}</small>
                      </>}
                    </div>)}
                  {canCreate && <button ref={trigger} className="primary" disabled={Temporal.PlainDate.compare(selected, today) < 0}
                    onClick={() => { add(true); notify('') }}>この日に予定を作成</button>}
                </>}
        </aside>
      </div>
    </div>
  </section>
}

