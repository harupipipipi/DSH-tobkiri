import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { currentEvidence } from './current.js'
import css from './evidence.css'

const name = 'tobkiri-goal-evidence'
const methods = { 'array-count': '配列の件数', 'exact-text': '文字列の完全一致', human: '人による確認' }
const statuses = { 'not-run': '未実行', unknown: '判定不能', pass: '合格', fail: '不合格' }
const errors = {
  SESSION: 'この会話の有効なローカル Agent が必要です。ここから会話を起動することはありません。',
  STALE: 'Goal またはターンが変わりました。現在の会話を確認してください。',
  BUSY: '別の検証が進行中です。完了後に読み直してください。',
  CONFLICT: '別の画面で更新されました。読み直してください。',
  INVALID: '条件の形式・文字数・対象のサイズを確認してください。',
  LIMIT: '条件数または試行回数の上限です。', DUPLICATE: 'この条件 ID は使われています。',
  PILOT: '試運転を確認できません。実行環境を確認してください。',
}
const reasons = {
  missing: '項目なし', type: '型が異なります', unreadable: 'JSON を安全に読み取れません',
  'no-version': '対象版が不明です', equal: '完全一致', different: '値が異なります',
  tool: '呼び出し結果を照合できません', review: '確認メモのみ。人の判断待ちです',
  cancelled: '応答の確定前に中断しました', stale: '検証時の会話や Goal を確認できません',
  'previous-turn': '最新の試行は別のターンです', 'other-version': '最新の試行は別の入力版です',
  pilot: '試運転を確認できません', pending: '対象の試行はまだありません',
  checked: '応答と入力版を照合済み。指定した JSON 条件だけの判定です',
  undecided: '応答は照合できましたが、条件の判定は見合わせます',
}
function CurrentVerdict({ entry, context, hash, pending }) {
  const result = pending ? null : currentEvidence(entry, context, hash)
  const status = result?.status ?? 'unknown'
  return <div aria-live="polite">
    <div className="tge-row"><strong>{entry.plan.requirement}</strong>
      <output data-status={status} aria-label="現版の判定">{statuses[status]}</output></div>
    {result && result.why !== 'pilot' && <small>
      {result.why === 'unreadable' && '応答は照合済み。'}{reasons[result.why]}
    </small>}
  </div>
}
function Receipt({ item, current, turn, latest }) {
  const { observation: obs } = item
  const observed = obs.reason === 'count' ? '観測 ' + obs.count + ' 件' :
    obs.reason === 'controls' ? '正例 ' + statuses[obs.positive] + '・反例 ' + statuses[obs.negative] : reasons[obs.reason]
  const version = item.kind === 'pilot' ? '試運転（対象外）' : !item.artifactHash ? '版不明' :
    item.turn !== turn ? '過去のターン' : !current ? '比較前' : current !== item.artifactHash ?
      '別の版' : latest ? '同じ版・最新' : '同じ版の過去試行'
  return <details>
    <summary>{version} · {statuses[item.status]} · {observed} · {item.elapsedMs} ms</summary>
    {obs.note && <p>確認メモ：<bdi>{obs.note}</bdi></p>}
    <dl>{[
      ['会話', item.sessionId], ['Goal', item.goalId + ' · 版 ' + item.revision],
      ['基準', 'ターン ' + item.turn + (item.open ? '（進行中）' : '（直近）') +
        ' · ラウンド ' + item.round + ' · 履歴位置 ' + item.cursor],
      ['条件', item.criterionId], ['条件 SHA-256', item.planHash],
      [item.kind === 'pilot' ? '対照の SHA-256' : '対象 SHA-256', item.artifactHash ?? '不明'],
      ['試行 ID', item.attemptId], ['実行ツール', item.tool ?? 'なし'],
      ['呼び出し ID', item.callId ?? '未発行'],
      ['呼び出し', item.invocation === 'ok' ? '応答を照合済み（条件の合否とは別）' : item.invocation === 'skipped' ? '実行なし' : '未確認'],
      ['照合値', item.proof ?? 'なし'], ['記録日時', new Date(item.observedAt).toLocaleString('ja-JP')],
    ].map(([key, value]) => <div key={key}><dt>{key}</dt><dd><bdi>{value}</bdi></dd></div>)}</dl>
  </details>
}

function Plan({ run, cancel }) {
  const [fixture, choose] = useState('')
  const human = fixture === 'human'
  function submit(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const plan = {
      id: form.get('criterion'), requirement: form.get('requirement'), fixture,
      field: human ? '' : form.get('field'),
      expected: human ? '' : fixture === 'array-count' ? Number(form.get('expected')) : form.get('expected'),
      limit: Number(form.get('limit')),
    }
    run({ op: 'prepare', plan })
  }
  return <form onSubmit={submit}>
    <label>条件 ID<input name="criterion" required maxLength={48} pattern="[A-Za-z][A-Za-z0-9._\-]*"
      placeholder="例：pages" autoComplete="off" /></label>
    <label>達成条件<input name="requirement" required maxLength={180} placeholder="例：目次に 3 章あること" /></label>
    <label>確認方法<select aria-label="確認方法" required value={fixture} onChange={e => choose(e.target.value)}>
      <option value="" disabled>選択してください</option>
      {Object.entries(methods).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
    </select></label>
    {fixture && !human && <div className="tge-row" key={fixture}>
      <label>直下の項目名<input name="field" required maxLength={48} placeholder="例：chapters" /></label>
      <label>期待値{fixture === 'array-count'
        ? <input name="expected" type="number" min="0" max="500" required placeholder="3" />
        : <input name="expected" required maxLength={100} />}</label>
    </div>}
    <label>試行上限（1〜8）<input type="number" name="limit" min="1" max="8" required defaultValue={4} /></label>
    <p>{human ? '操作・見た目の確認メモを対象版に紐付けます。自動で合格にはしません。' :
      '試運転では指定の値を持つ小さな正例と、項目がない反例を照合します。試運転は本番の証拠になりません。'}</p>
    <div className="tge-row">
      {cancel && <button type="button" onClick={cancel}>戻る</button>}
      <button className="tge-main" disabled={!fixture}>{human ? '確認条件を登録' : '条件を登録して試運転'}</button>
    </div>
  </form>
}

function Panel({ context, objective }) {
  const [book, update] = useState()
  const [selection, select] = useState('')
  const [text, edit] = useState('')
  const [identified, setHash] = useState(null)
  const hash = identified?.text === text ? identified.hash : null
  const [review, note] = useState('')
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  const active = useRef()
  const entry = book?.entries.find(e => e.plan.id === selection)
  const plan = entry?.plan
  const human = plan?.fixture === 'human'
  const pilotOK = human || entry?.pilot?.status === 'pass'
  useEffect(() => {
    let valid = true
    async function identify() {
      const input = new TextEncoder().encode(text)
      if (!text.trim() || !text.isWellFormed() || input.length > 16384) return
      const bytes = await crypto.subtle.digest('SHA-256', input)
      if (valid) setHash({ text, hash: Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('') })
    }
    void identify().catch(() => { if (valid) setHash(null) })
    return () => { valid = false }
  }, [text])
  useEffect(() => () => active.current?.abort(), [])

  async function run(action) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    lock(true)
    warn('')
    try {
      const body = { ref: context, ...action }
      if (action.op !== 'read') Object.assign(body, { epoch: book.epoch, revision: book.revision })
      const response = await fetch('/tobkiri/goal-evidence', {
        method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
      })
      const data = await response.json()
      controller.signal.throwIfAborted()
      if (!response.ok) {
        if (response.status === 403 || data.error === 'STALE') update(undefined)
        return warn(data.error ?? 'UNVERIFIED')
      }
      update(data)
      select(action.plan?.id ?? data.entries.find(e => e.plan.id === selection)?.plan.id ?? data.entries[0]?.plan.id ?? '')
      if (action.op === 'test') note('')
    } catch {
      if (!controller.signal.aborted) warn('UNVERIFIED')
    } finally {
      if (active.current === controller) { active.current = null; lock(false) }
    }
  }
  return <section className="tge" aria-label="Goal の検証" spellCheck={false}>
    <strong>Goal · 版 {context.revision} · ターン {context.turn}</strong>
    <p className="tge-goal"><bdi>{objective}</bdi></p>
    <p>貼り付けた JSON の指定条件だけを検証します。実操作や見た目の確認、Goal 自体の完了は代行しません。</p>
    <p>入力はローカルで処理します。証跡は同じ会話の現在の Goal 版に限り、一時保持します。</p>
    {book?.entries.length === 0 && <p>参照できる条件・証跡はありません。再起動前の結果は引き継がれません。</p>}
    {error && <p role="alert">{errors[error] ?? '結果を確認できません。読み直してください。'}</p>}
    <fieldset disabled={busy}>
      <div className="tge-row">
        <button onClick={() => run({ op: 'read' })}>{book ? '証跡を読み直す' : 'この Goal で検証を開く'}</button>
        {entry && <button disabled={book.entries.length >= 8} onClick={() => { select(''); note('') }}>条件を追加</button>}
      </div>
      {book && !entry && <Plan run={run} cancel={book.entries.length ? () => select(book.entries[0].plan.id) : null} />}
      {entry && <>
        <label>条件<select aria-label="条件" value={selection} onChange={e => { select(e.target.value); note('') }}>
          {book.entries.map(e => <option key={e.plan.id} value={e.plan.id}>{e.plan.id} · {e.plan.requirement}</option>)}
        </select></label>
        <div className="tge-card">
          <CurrentVerdict entry={entry} context={context} hash={hash} pending={busy || !!error} />
          <p>{methods[plan.fixture]} {!human && <bdi> · {plan.field} = {String(plan.expected)}</bdi>}</p>
          {entry.pilot && <Receipt item={entry.pilot} />}
          {!pilotOK && <p role="alert">試運転を確認できないため未検証です。環境を確認し、新しい条件 ID で試してください。</p>}
        </div>
        <label>検証対象の JSON<textarea aria-label="検証対象の JSON" value={text} rows={4} maxLength={16384} placeholder={'{"chapters":["序","本編","結び"]}'}
          onChange={e => { edit(e.target.value); setHash(null); note('') }} /></label>
        <small>{hash ? '現版 SHA-256：' + hash : '対象版不明。検証できるのは 16 KiB 以下の入力です。'}</small>
        {human && <label>確認メモ<input aria-label="確認メモ" value={review} maxLength={300} onChange={e => note(e.target.value)} /></label>}
        <div className="tge-row">
          <small>{entry.trials.length} / {plan.limit} 回 · 毎回初期状態から</small>
          <button className="tge-main" disabled={!pilotOK || !hash || entry.trials.length >= plan.limit || (human && !review.trim())}
            onClick={() => run({ op: 'test', criterionId: plan.id, text, review: human ? review : '' })}>
            {human ? '確認メモを記録' : 'この版を検証'}</button>
        </div>
        {entry.trials.length > 0 && <div className="tge-card"><strong>試行履歴 · 新しい順</strong>
          {entry.trials.toReversed().map((item, i) => <Receipt key={item.attemptId} item={item}
            current={busy || error ? null : hash} turn={context.turn} latest={i === 0} />)}
        </div>}
      </>}
    </fieldset>
  </section>
}

export const inject = []
export function apply(ctx) {
  ctx.inject(['connection', 'sidebarRightTabs', 'slots'], scope => {
    if (!scope.connection.isLoopback) return
    const generation = scope.connection.generation
    function Body({ sessionId, useTabInfo, useProjection }) {
      const { tab } = useTabInfo()
      const connected = useSyncExternalStore(generation.subscribe, generation.getSnapshot)
      const goal = useProjection('goal')?.goal
      const turn = useProjection('turnOutline')?.at(-1)?.turn ?? 0
      if (!tab.visible || !connected) return null
      if (!goal || goal.phase === 'complete') return <p className="tge">未完了の Goal がある会話で開いてください。</p>
      const context = { sessionId, goalId: goal.id, revision: goal.revision, turn }
      return <Panel key={JSON.stringify([connected.id, context])} context={context} objective={goal.objective} />
    }
    scope.effect(() => {
      const style = document.createElement('style')
      style.textContent = css
      document.head.append(style)
      return () => style.remove()
    }, name + '.style')
    scope.effect(() => scope.sidebarRightTabs.register({
      id: name, kind: name, title: () => 'Goal の検証',
      guide: [{ id: 'evidence', order: 46, title: () => 'Goal の検証', description: () => '条件と成果物の版を照合' }],
    }), name + '.tab')
    const slot = 'sidebar.right.pane.tab'
    scope.effect(() => scope.slots.inject(slot, () =>
      scope.slots.register({ name: slot, key: name }, Body)), name + '.body')
  })
}
