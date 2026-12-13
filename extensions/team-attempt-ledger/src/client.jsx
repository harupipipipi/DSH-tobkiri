import React, { useLayoutEffect, useRef, useState } from 'react'

const plugin = 'tobkiri-team-attempt-ledger'
const title = () => 'Team 試行台帳'
const css = `
.tal{height:100%;min-width:0;box-sizing:border-box;overflow:auto;padding:14px;font-size:14px;line-height:1.55;overflow-wrap:anywhere}
.tal p{margin:.45rem 0}.tal small{display:block;opacity:.78}
.tal section,.tal article{border:1px solid #8191a750;border-radius:12px;padding:12px;margin:12px 0}
.tal article[data-phase=uncertain]{border-color:#da892c}
.tal label{display:block;margin:8px 0}
.tal :is(input,textarea,select){background:transparent;color:inherit;border:1px solid #8191a788;border-radius:7px;display:block;box-sizing:border-box;width:100%;font:inherit;padding:7px}
.tal button{border:1px solid #8191a766;border-radius:8px;background:transparent;color:inherit;cursor:pointer;padding:6px 10px;margin:5px 6px 0 0;font:inherit;font-size:13px}
.tal button:disabled{opacity:.5;cursor:default}.tal button.primary{background:#1d58a0;color:white}
.tal pre{white-space:pre-wrap;font:inherit;background:#8191a714;padding:9px;border-radius:8px}
.tal [role=status]:not(:empty){padding:8px;background:#f6ab271c;border-radius:7px;margin-top:10px}`

async function post(body) {
  const response = await fetch('api/tobkiri-team-ledger/view', {
    mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    method: 'POST', headers: { 'content-type': 'application/json', 'x-tobkiri-team-ledger': 'manual-1' },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw Error((await response.json()).error)
  return response.json()
}

const phases = {
  waiting: '受領待ち', active: '進行中（手動）', failed: '失敗を確認', cancelled: '停止・取消を確認',
  lost: '結果不明', reported: '結果受領・成否未検証',
}
const uncertain = { lost: '連絡途絶', restart: '再起動・再接続', task: '担当・版を照合できません', expired: '確認期限切れ' }
const error = {
  changed: '版、対象、担当、接続のいずれかが変わりました。', pending: '前の試行が未確定、または記録が空です。',
  invalid: '名前・役割は各36字以内、役割は重複なしで8件までです。',
  duplicate: 'この定義名または担当・版は登録済みです。', full: '台帳の件数上限に達しました。',
  limit: 'この定義の並行枠が埋まっています。ほかの会話の未確認分も枠に含みます。',
  uncertain: '不明な試行です。実際の停止を確認するまで再試行できません。',
}
const time = ms => new Date(ms).toLocaleString('ja-JP')
const closed = a => ['failed', 'cancelled', 'reported'].includes(a.phase)

function Trial({ item, current, step }) {
  const last = item.attempts.at(-1)
  const phase = item.reason ? 'uncertain' : last.phase
  const action = (event, text) => <button onClick={() => step(item, last, event)}>{text}</button>
  return <article data-phase={phase}>
    <strong>{item.task.id} · 版{item.task.revision} / {item.role}</strong>
    <small>記録時の担当：{item.task.ownerId}</small>
    <small>割当 ID：{item.id}</small>
    {!item.current && <small>現在の担当と版には一致しません。過去の記録です。</small>}
    <p>試行 {item.attempts.length} · {item.reason ? '要確認：' + uncertain[item.reason] : phases[phase]}</p>
    <small>試行 ID：{last.id}</small>
    {!closed(last) && <small>確認期限：{time(last.until)}（自動解放なし）</small>}
    {current && <>
      {phase === 'waiting' && action('accept', '受領を記録')}
      {phase === 'active' && action('reported', '結果受領を記録')}
      {['waiting', 'active'].includes(phase) && <>
        {action('lost', '結果不明を記録')}{action('failed', '失敗を記録')}
      </>}
      {!closed(last) && action('cancelled', '停止を確認して取消記録')}
      {['failed', 'cancelled'].includes(phase) && item.current && action('retry', '次の試行を記録')}
    </>}
    <details><summary>試行履歴（{item.attempts.length}）</summary>
      {item.attempts.map((a, i) => <p key={a.id}>
        {i + 1}. {a === last && item.reason ? '要確認' : phases[a.phase]}
        <small>{a.id}</small>
        {a.lostAt && <small>結果不明：{time(a.lostAt)}</small>}
        <small>記録：{time(a.created)}{a.accepted ? ' / 受領：' + time(a.accepted) : ''} / 更新：{time(a.changed)}</small>
      </p>)}
    </details>
  </article>
}

function Panel({ sessionId, signal }) {
  const [data, set] = useState()
  const [busy, lock] = useState(false)
  const [notice, tell] = useState('')
  const [stale, invalidate] = useState(false)
  const [definition, change] = useState({ name: '', roles: '', limit: 1 })
  const [choose, pick] = useState('')
  const [task, selectTask] = useState('')
  const [role, selectRole] = useState('')
  const gate = useRef({})
  useLayoutEffect(() => () => { gate.current = {} }, [])
  async function request(op, fields = {}) {
    const owner = gate.current
    const live = () => owner === gate.current && !signal.aborted
    if (!live() || owner.busy || (stale && op !== 'list')) return
    owner.busy = true
    lock(true)
    tell('')
    try {
      const version = op === 'list' ? {} : { version: data.version, stamp: data.stamp }
      const next = await post({ op, sessionId, ...version, ...fields })
      if (!live()) return
      set(next)
      invalidate(false)
      selectTask('')
      selectRole('')
      pick('')
      if (op === 'define') change({ name: '', roles: '', limit: 1 })
      if (op !== 'list') tell('手動記録を保存しました。Agent の状態は変更していません。')
    } catch (e) {
      if (live()) {
        invalidate(true)
        tell((error[e.message] || 'この会話の台帳を確認できません。') + ' 再実行せず、最新を確認してください。')
      }
    } finally {
      if (live()) { owner.busy = false; lock(false) }
    }
  }
  const current = data?.runs.at(-1)
  const def = id => data.teams.find(t => t.id === id)
  const available = data?.tasks.filter(task => !data.runs.some(r => r.assignments.some(a =>
    a.task.id === task.id && (a.task.revision === task.revision || !closed(a.attempts.at(-1))))))
  const selected = available?.find(t => t.id === task)
  const free = !current || current.assignments.every(a => closed(a.attempts.at(-1)))
  const choices = data?.teams.filter(t => !current || current.assignments.length || current.team !== t.id)
  const step = (a, trial, event) => request('step', { run: current.id, assignment: a.id, attempt: trial.id, event })

  return <div className="tal" role="region" aria-label={title()}>
    <style>{css + '.tal fieldset{min-width:0;border:0;padding:0;margin:0}.tal summary{cursor:pointer;margin:10px 0}.tal h3{font-size:16px;margin:.45em 0}'}</style>
    <h3>Team 試行台帳</h3>
    <p>手動記録のみ。実際の割当・実行・停止や権限の変更はしません。</p>
    <small>この会話：{sessionId}</small>
    <button className="primary" disabled={busy} onClick={() => request('list')}>{data ? '最新を確認' : '担当と台帳を表示'}</button>
    <div role="status">{notice}</div>
    {data && <fieldset disabled={busy || stale}>
      <small>{time(data.at)} 時点 · 台帳 {data.version}</small>
      {!data.enabled && <p>この会話の公式 Team は無効です。新規記録には、標準画面での有効化と担当の指定が必要です。</p>}
      {data.enabled && <>
        <details open={!data.teams.length || undefined}>
          <summary>この Workspace に固定の役割定義を保存</summary>
          <label>定義名<input maxLength={36} value={definition.name} onChange={e => change({ ...definition, name: e.target.value })}/></label>
          <label>役割（半角カンマ区切り）<input value={definition.roles} maxLength={295} onChange={e => change({ ...definition, roles: e.target.value })}/></label>
          <label>並行枠（未確認分を含む）<select value={definition.limit} onChange={e => change({ ...definition, limit: Number(e.target.value) })}>
            {[1,2,3,4,5,6,7,8].map(n => <option key={n}>{n}</option>)}</select></label>
          <button disabled={!definition.name || !definition.roles} onClick={() => request('define', {
            definition: { ...definition, roles: definition.roles.split(',') },
          })}>定義を保存</button>
        </details>
        {Boolean(choices.length && free) && <section>
          <label>再利用する定義<select value={choose} onChange={e => pick(e.target.value)}>
            <option value="">選択してください</option>
            {choices.map(t => <option value={t.id} key={t.id}>{t.name} · {t.roles.join(' / ')} · {t.occupied}/{t.limit}</option>)}
          </select></label>
          <button disabled={!choose} onClick={() => request('use', { team: choose })}>この定義で記録を開始</button>
        </section>}
        <details><summary>公式 Team の現担当（{data.tasks.length} 件）</summary>
          {data.tasks.map(t => <p key={t.id}>{t.id} · 版{t.revision} / {t.ownerId}</p>)}
        </details>
      </>}
      {data.runs.slice().reverse().map(r => {
        const t = def(r.team)
        return <section key={r.id}>
          <h3>{t.name} · 第{r.generation}回</h3>
          <small>定義 v{t.revision} / {t.occupied} / {t.limit} 枠使用中（同じ定義の全会話）</small>
          <details><summary>定義と記録 ID</summary>
            <small>定義：{t.id} · {t.roles.join(' / ')}</small><small>SHA-256：{t.hash}</small>
            <small>記録：{r.id} / {time(r.created)}</small>
          </details>
          {r === current && data.enabled && (available.length ? <>
            <label>公式タスク<select value={task} onChange={e => selectTask(e.target.value)}>
              <option value="">選択してください</option>
              {available.map(a => <option key={a.id} value={a.id}>{a.id} · 版{a.revision} / {a.ownerId}</option>)}
            </select></label>
            <label>担当の役割<select value={role} onChange={e => selectRole(e.target.value)}>
              <option value="">選択してください</option>{t.roles.map(v => <option key={v}>{v}</option>)}
            </select></label>
            <button disabled={!selected || !role || t.occupied >= t.limit}
              onClick={() => request('record', { run: r.id, role, task: selected })}>割当と試行を記録</button>
          </> : <p>記録できる新しい担当タスクはありません。</p>)}
          {r.assignments.slice().reverse().map(a => <Trial key={a.id} item={a} current={r === current} step={step}/>)}
        </section>
      })}
    </fieldset>}
  </div>
}

export const inject = []
export function apply(ctx) {
  ctx.inject(['slots', 'sidebarRightTabs'], scope => {
    function Body({ sessionId, useTabInfo, useAccess }) {
      const { tab } = useTabInfo()
      const allowed = useAccess('session/prompt')
      if (!tab.visible || tab.signal.aborted) return null
      if (!allowed || !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname))
        return <p>ローカル環境で会話の入力権限が必要です。</p>
      return <Panel key={sessionId} sessionId={sessionId} signal={tab.signal}/>
    }
    const slot = 'sidebar.right.pane.tab'
    scope.effect(() => scope.slots.inject(slot, () => scope.slots.register({ name: slot, key: plugin }, Body)))
    scope.effect(() => scope.sidebarRightTabs.register({
      id: plugin, kind: plugin, title, keepMounted: true,
      guide: [{ id: 'open', order: 754, title, description: () => '現在の Team の担当と試行を記録します。' }],
    }))
  })
}
