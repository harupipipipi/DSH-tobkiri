import React, { useEffect, useRef, useState } from 'react'
import { PAGE, history, observe, tasks } from './history.js'
import css from './history.css'

const ID = 'tobkiri-schedule-history'
const names = {
  completed: 'ターン正常終了', aborted: 'ターン中止', error: 'ターン失敗',
  accepted: '受理済み・終了未確認', running: '照合時に実行中',
  waiting: '照合時に会話が入力待ち',
  interrupted: '中断後の復旧・結果未確認', forked: '分岐時の記録・結果未確認',
  blocked: '進行をブロック', 'max-tokens': '出力上限に到達',
  unknown: '終了理由未確認', unconfirmed: '受理を確認できません',
  partial: '読取上限・結果未確認', unavailable: '権限・記録を確認できません',
  reading: '照合中…', ready: 'ターン未照合',
}
const fmt = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'medium' })

function Icon({ size }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" aria-hidden="true">
    <path d="M3 4v5h5M3 9a9 9 0 1 1 .8 8M12 7v5l3 2"/>
  </svg>
}

export const inject = []
export function apply(ctx) {
  ctx.inject(['slots', 'remote', 'remote.schedule', 'remote.session', 'remoteAccess', 'connection',
    'uiSession', 'sessions', 'workspaces'], scope => {
    if (scope.connection.isLoopback !== true) return
    scope.remoteAccess.whenAccess('schedule/list', () =>
      scope.remoteAccess.whenAccess('schedule/history', function* () {
        const api = {
          list: offset => scope.remote.schedule.list({ limit: PAGE, offset }),
          history: (id, before) => scope.remote.schedule.history({ id, limit: PAGE, ...(before ? { before } : {}) }),
          generation: scope.connection.generation,
          sessions: scope.sessions.list, workspaces: scope.workspaces.list,
          when: (...args) => scope.uiSession.whenAccess(...args),
          session: {
            events: (...args) => scope.remote.session.events(...args),
            state: (...args) => scope.remote.session.state(...args),
          },
          invalidate(fn) {
            const changed = scope.remote.$on('schedule/changed', fn)
            const reset = scope.on('connection/reset', fn)
            const generation = scope.connection.generation.subscribe(fn)
            return () => { changed(); reset(); generation() }
          },
        }
        yield scope.slots.inject('main', () => scope.slots.register({
          name: 'main', key: ID, inject: () => ({ api }),
        }, Panel))
        yield scope.slots.inject('sidebar.panellist', () => scope.slots.register({
          name: 'sidebar.panellist', id: ID, order: 12, label: () => '予定の配信履歴',
        }, Icon))
      }))
  })
}

function Delivery({ api, row, generation }) {
  const [outcome, update] = useState({ status: 'ready' })
  const stop = useRef(null)
  useEffect(() => () => stop.current?.(), [])
  function inspect() {
    stop.current?.()
    update({ status: 'reading' })
    stop.current = observe(api, row, result => update({ ...result, checked: Date.now() }), generation)
  }
  return <li>
    <div className="tsh-line">
      <div>
        <strong>配信済み</strong> <time dateTime={row.deliveredAt} title={row.deliveredAt}>{fmt.format(new Date(row.deliveredAt))}</time>
        <small>基準時刻　<time dateTime={row.scheduledAt} title={row.scheduledAt}>{fmt.format(new Date(row.scheduledAt))}</time></small>
      </div>
      <span role="status" data-state={outcome.status}>{names[outcome.status]}</span>
      <button disabled={outcome.status === 'reading'} onClick={inspect}>{outcome.checked ? '再照合' : 'ターンを照合'}</button>
    </div>
    {outcome.checked && <small>照合日時　{fmt.format(outcome.checked)}</small>}
    {outcome.turn && <details>
      <summary>会話とターン {outcome.turn} の記録を開く</summary>
      <dl>
        <dt>会話 ID</dt><dd><bdi>{row.targetSessionId}</bdi></dd>
        <dt>メッセージ ID</dt><dd><bdi>{row.messageId}</bdi></dd>
        <dt>受理</dt><dd>ステップ {outcome.step} · user/message #{outcome.input}</dd>
        <dt>ターン</dt><dd>開始 #{outcome.start} · {outcome.end == null ? '終了記録なし' : '終了 #' + outcome.end}</dd>
        <dt>読取位置</dt><dd>#{outcome.cursor}</dd>
      </dl>
    </details>}
  </li>
}

function Panel({ api }) {
  const [view, show] = useState({})
  const serial = useRef(0)
  useEffect(() => {
    const off = api.invalidate(() => {
      ++serial.current
      show({ note: '接続または予定が変わりました。もう一度選んでください。' })
    })
    return () => { ++serial.current; off() }
  }, [api])
  async function read(query) {
    const revision = ++serial.current
    const generation = api.generation.getSnapshot()?.id
    if (!generation || (view.generation !== undefined && generation !== view.generation)) {
      show({ note: '接続を確認して、予定を選び直してください。' })
      return
    }
    show({ busy: true })
    try {
      const data = await query()
      if (revision === serial.current) {
        show(generation === api.generation.getSnapshot()?.id
          ? { ...data, generation } : { note: '接続が変わりました。もう一度選んでください。' })
      }
    } catch {
      if (revision === serial.current) show({ note: '記録を取得できません。接続や予定の保存状況を確認してください。' })
    }
  }
  const list = (offset = 0) => read(async () => ({ catalog: tasks(await api.list(offset), offset) }))
  const select = (task, cursors = []) => read(async () => ({
    catalog: view.catalog, task, cursors,
    page: history(await api.history(task.id, cursors.at(-1)), task.id, cursors.at(-1), view.page),
  }))
  const { catalog, task, page, cursors } = view
  return <section className="tsh-panel" aria-label="予定の配信履歴">
    <style>{css}</style>
    <div className="tsh-wrap">
      <header>
        <h1>予定の配信履歴</h1>
        <button disabled={view.busy} onClick={() => list(catalog?.offset)}>{task ? '一覧に戻る' : catalog ? '一覧を更新' : '予定を選ぶ'}</button>
      </header>
      <p>配信済みは、指示が会話の受信箱に保存されたという意味です。実行の完了ではありません。</p>
      {view.busy && <p role="status">読み込み中…</p>}
      {view.note && <p role="alert">{view.note}</p>}
      {!catalog && !view.busy && <small>この端末のホストにある予定を表示します。ここから実行や再送はしません。</small>}
      {catalog && !task && <>
        <h2>確認する予定</h2>
        {!catalog.items.length && <p>このページに予定はありません。</p>}
        <ul>{catalog.items.map(item => <li key={item.id}>
          <button className="tsh-task" onClick={() => select(item)}>
            <bdi>{item.title}</bdi><small><bdi>{item.id}</bdi></small>
          </button>
        </li>)}</ul>
        <nav>
          {catalog.offset > 0 && <button onClick={() => list(catalog.offset - PAGE)}>前の予定</button>}
          {catalog.more && <button onClick={() => list(catalog.offset + PAGE)}>次の予定</button>}
        </nav>
      </>}
      {page && <>
        <h2><bdi>{task.title}</bdi></h2>
        <small>予定 ID　<bdi>{task.id}</bdi></small>
        <p>「ターンを照合」で、その回の配信先の会話を読み取ります。ターンは複数の指示を含むため、正常終了でも個々の指示の達成は保証されません。</p>
        <small>{fmt.resolvedOptions().timeZone} · 新しい配信順。基準時刻は予定時刻または手動配信などの受付時刻です。</small>
        {page.missing && <p>古い記録には欠落の可能性があります。</p>}
        {page.pruned && <p>保存上限により一部の記録が削除されています。</p>}
        {!page.rows.length && <p>保存された配信記録はありません。</p>}
        <ul>{page.rows.map((row, i) => row
          ? <Delivery key={JSON.stringify([row.id, row.messageId, row.targetSessionId])}
              api={api} row={row} generation={view.generation} />
          : <li key={i}>識別できない配信記録・結果未確認</li>)}</ul>
        <nav>
          {cursors.length > 0 && <button onClick={() => select(task, cursors.slice(0, -1))}>新しい記録</button>}
          {page.before && !cursors.includes(page.before) &&
            <button onClick={() => select(task, [...cursors, page.before])}>古い記録</button>}
        </nav>
      </>}
    </div>
  </section>
}
