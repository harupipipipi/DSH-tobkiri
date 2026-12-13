import React, { useEffect, useRef, useState } from 'react'
import { actions, check, digest, endpoint, message, models, namespace, path, provider, system } from './contract.js'

const actionName = { delivery: '納品', publish: '公開', both: '納品と公開' }
const resultName = { changes: '修正提案あり', uncertain: '判定不能', no_findings: '指摘なし' }

const css = `
.tfd-review{max-width:48rem;line-height:1.55;overflow-wrap:anywhere}
.tfd-review p{margin:.45rem 0}
.tfd-review h3{margin:.25rem 0;font-size:1.07em}
.tfd-review fieldset,.tfd-review article{border:1px solid #8494ac66;border-radius:12px;padding:16px;margin:14px 0;min-width:0}
.tfd-review label{display:block;margin:8px 0}
.tfd-review :is(select,input:not([type=checkbox]),textarea){display:block;width:100%;box-sizing:border-box;min-width:0;padding:8px;border:1px solid #8494ac90;border-radius:7px;background:transparent;color:inherit;font:inherit}
.tfd-review button{padding:8px 13px;border:1px solid #8494ac80;border-radius:8px;background:transparent;color:inherit;margin:6px 6px 0 0;cursor:pointer}
.tfd-review button.tfd-primary{background:#1856ab;color:#fff;border-color:#1856ab}
.tfd-review button:disabled{opacity:.5;cursor:default}
.tfd-review pre{font-size:.92em;white-space:pre-wrap;overflow-wrap:anywhere}
.tfd-review .tfd-note{background:#6c92b714}
.tfd-review .tfd-warning{background:#e5a42720;padding:9px;border-radius:7px}
`

async function post(payload) {
  const response = await fetch(path.slice(1), {
    method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: { 'content-type': 'application/json', 'x-tobkiri-review': 'draft-v1' }, body: JSON.stringify(payload),
  })
  check(response.ok)
  return response.json()
}

function Editor({ remote, canWrite }) {
  const [state, setState] = useState()
  const [policy, setPolicy] = useState({})
  const [draft, setDraft] = useState({ action: 'delivery', body: '', target: '' })
  const [preview, setPreview] = useState()
  const [result, setResult] = useState()
  const [ack, setAck] = useState()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [consented, consent] = useState(false)
  const [interrupted, setInterrupted] = useState(false)
  const session = useRef({})

  function reset() {
    const { id } = session.current
    session.current = {}
    if (id) void post({ op: 'cancel', id }).catch(() => {})
    setBusy(false)
    setPreview(undefined)
    setResult(undefined)
    consent(false)
    setAck(undefined)
  }
  useEffect(() => () => {
    const { id } = session.current
    session.current = {}
    if (id) void post({ op: 'cancel', id }).catch(() => {})
  }, [])

  useEffect(() => {
    if (!preview || ack) return
    const timer = setTimeout(() => {
      reset()
      setError(true)
    }, Math.max(0, preview.expires - Date.now()))
    return () => clearTimeout(timer)
  }, [preview, ack])

  async function run(task) {
    const active = session.current
    if (active.busy) return
    active.busy = true
    setBusy(true)
    setError(false)
    setInterrupted(false)
    try { await task(active) }
    catch {
      if (active === session.current) {
        reset()
        setError(true)
      }
    } finally {
      active.busy = false
      if (active === session.current) setBusy(false)
    }
  }

  function load(save) {
    reset()
    run(async active => {
      if (save) {
        check(canWrite)
        const update = await remote.settings.update(namespace, policy, state.revision)
        check(update?.ok && update.value.ns === namespace)
      }
      const value = await post({ op: 'status' })
      if (active !== session.current) return
      setState(value)
      setPolicy({ mode: value.mode, action: value.action, reviewer: value.reviewer })
      if (value.action !== 'both') setDraft(old => ({ ...old, action: value.action }))
    })
  }

  function prepare() {
    run(async active => {
      check(state.provider === provider && state.endpoint === endpoint && models.includes(state.reviewer))
      const hash = await digest(draft)
      const ticket = await post({ op: 'prepare', action: draft.action, hash, stamp: state.stamp })
      if (active !== session.current) {
        await post({ op: 'cancel', id: ticket.id })
        return
      }
      active.id = ticket.id
      setPreview({ hash, expires: ticket.expires })
    })
  }

  function send(event) {
    if (!event.nativeEvent.isTrusted || !consented || !preview || result || Date.now() >= preview.expires) return
    run(async active => {
      check(await digest(draft) === preview.hash && active === session.current)
      const review = await post({ op: 'review', id: active.id, draft })
      if (active !== session.current) return
      check(review.hash === preview.hash)
      setResult(review)
    })
  }

  function confirm() {
    run(async active => {
      const hash = await digest(draft)
      check(active === session.current && result.hash === hash)
      const response = await post({ op: 'ack', id: active.id, hash })
      check(response.read === true)
      if (active !== session.current) return
      active.id = undefined
      setAck(response)
    })
  }

  const dirty = state && Object.keys(policy).some(key => policy[key] !== state[key])
  const disabled = busy || !!preview
  const requesting = busy && consented && !result
  const uncertain = result?.verdict === 'uncertain'
  return <section className="tfd-review">
    <style>{css}</style>
    <h3>公開・納品前の原稿レビュー</h3>
    <p>入力した原稿だけを、既定とは異なるモデルで確認します。公開・納品・操作の承認は行いません。</p>
    <button type="button" disabled={disabled} onClick={() => load(false)}>{state ? '設定を再読込' : 'このプロファイルの設定を開く'}</button>
    {error && <p role="alert" className="tfd-warning">確認できませんでした。設定変更・有効期限・接続状態を確認し、設定を再読込してください。依頼後は送信や課金の有無が不明な場合があります。自動再送はありません。</p>}
    {interrupted && <p role="alert" className="tfd-warning">中止できたかどうかとレビュー結果は未確認です。送信済みの内容や発生した料金は取り消せません。</p>}
    {state && <>
      <fieldset disabled={disabled || !canWrite}>
        <legend>この画面の判定条件</legend>
        <label>モード<select value={policy.mode} onChange={e => setPolicy({ ...policy, mode: e.target.value })}>
          <option value="off">OFF</option><option value="warn">警告</option><option value="block">ブロック</option>
        </select></label>
        <label>対象操作<select value={policy.action} onChange={e => setPolicy({ ...policy, action: e.target.value })}>
          {[...actions, 'both'].map(k => <option key={k} value={k}>{actionName[k]}</option>)}
        </select></label>
        <label>レビュー担当モデル<select value={policy.reviewer} onChange={e => setPolicy({ ...policy, reviewer: e.target.value })}>
          {models.map(k => <option key={k}>{k}</option>)}
        </select></label>
        <p>ブロックでは指摘が残る版を「確認済み」にできません。DSH の別画面や外部操作は制御しません。</p>
        {canWrite && <button type="button" disabled={!dirty} onClick={() => load(true)}>設定を保存</button>}
      </fieldset>
      {!canWrite && <p>設定は読み取り専用です。</p>}
      {!dirty && state.problem === 'route' && <p>送信先かモデルを確認できません。公式 DeepSeek API の接続先が明示され、対象モデルが登録済みのプロファイルでのみ使えます。</p>}
      {!dirty && state.problem === 'same-model' && <p>既定と異なるレビュー担当モデルを選んでください。</p>}
      {!dirty && state.stamp && <>
        <fieldset disabled={disabled}>
          <legend>手入力の原稿</legend>
          <label>今回の操作<select value={draft.action} onChange={e => setDraft({ ...draft, action: e.target.value })}>
            {actions.filter(k => state.action === 'both' || state.action === k).map(k => <option key={k} value={k}>{actionName[k]}</option>)}
          </select></label>
          <label>対象・宛先の呼称<input maxLength={96} value={draft.target} autoComplete="off" spellCheck={false}
            onChange={e => setDraft({ ...draft, target: e.target.value })}/></label>
          <label>原稿本文<textarea rows={5} maxLength={8192} value={draft.body} autoComplete="off" spellCheck={false}
            onChange={e => setDraft({ ...draft, body: e.target.value })}/></label>
          <p>個人情報や秘密は入力しないでください。ファイルや会話は読みません。</p>
          <button type="button" className="tfd-primary" disabled={!draft.target.trim() || !draft.body.trim()} onClick={prepare}>送信内容を確認</button>
        </fieldset>
        {preview && <article className="tfd-note">
          <h3>{actionName[draft.action]}用 · {draft.target}</h3>
          <p>レビュー担当：{state.reviewer}（{state.provider}）</p>
          <p>モデルの送信先：{state.endpoint}</p>
          <p>対象版 SHA-256：<code>{preview.hash}</code></p>
          {!ack && <p>照合期限：{new Date(preview.expires).toLocaleTimeString('ja-JP')}</p>}
          {!result && <>
            {requesting
              ? <p role="status">レビューを依頼中です。送信済みの内容や発生した料金は取り消せません。</p>
              : <p>プレビューです。原稿はまだモデルに送っていません。</p>}
            <h3>送信する指示と資料</h3>
            <pre>{system}</pre><pre>{message(draft)}</pre>
            <label><input type="checkbox" checked={consented} disabled={busy} onChange={e => consent(e.target.checked)}/> 上記をこのモデルに送ります。API 利用料が発生する場合があります。</label>
            <button type="button" className="tfd-primary" disabled={busy || !consented} onClick={send}>1回だけレビューを依頼</button>
          </>}
          {result && <div role="status">
            <h3>{resultName[result.verdict]}</h3>
            {result.issues.length > 0 && <ul>{result.issues.map((item, i) => <li key={i}>{item}</li>)}</ul>}
            <p>残るリスク：{result.risk}</p>
            <p>公開・納品は未実行です。モデルの指摘は参考情報です。</p>
            {!ack && <button type="button" className="tfd-primary" disabled={busy} onClick={confirm}>
              {uncertain ? '指摘を確認する（判定不能のまま）'
                : result.needsRevision ? '指摘を確認する（要修正のまま）' : 'この版の指摘を確認済みにする'}
            </button>}
            {ack && <p className="tfd-warning">{uncertain
              ? (ack.needsRevision ? '判定不能です。この版は確認済みになりません。' : '指摘を読みました。判定不能のままで、操作の承認ではありません。')
              : ack.needsRevision ? '要修正。原稿を直してから再度レビューしてください。' : 'この版のレビューを確認しました。操作の承認ではありません。'}</p>}
          </div>}
          <button type="button" onClick={() => { setInterrupted(requesting); reset() }}>
            {ack ? '原稿に戻る' : result ? '結果を閉じて原稿に戻る'
              : requesting ? '中止を依頼して原稿に戻る' : '取り消して原稿に戻る'}
          </button>
        </article>}
      </>}
    </>}
  </section>
}

export const inject = []
export function apply(ctx) {
  ctx.inject(['slots', 'remoteAccess', 'remote', 'remote.settings'], scope => {
    scope.remoteAccess.whenAccess('settings/describe', () =>
      scope.slots.inject('settings.section', () => scope.slots.register({
        name: 'settings.section', id: namespace, order: 22, label: () => '原稿レビュー',
      }, function Section({ useRemoteAccess }) {
        return <Editor remote={scope.remote} canWrite={useRemoteAccess('settings/update')}/>
      })))
  })
}
