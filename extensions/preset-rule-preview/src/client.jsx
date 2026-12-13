import React, { useRef, useState } from 'react'
import { latest, modes } from './rules.js'
import { inspect, load, namespace, preview, refreshTarget, save } from './profile.js'

const reasons = new Map([
  ['missing', '未登録または削除済み'], ['broken', '構成エラー'], ['duplicate', 'ID が重複'],
  ['roster-unavailable', '登録一覧を確認できません'],
  ['restricted', '現在の設定では利用不可'], ['no-inventory', '構成を確認できません'],
  ['unreadable', '登録内容を確認できません'], ['changed', '対象の版または状態が変わりました。選び直してください。'],
  ['invalid-journal', '保存データの形式が不正です。上書きしません。'],
  ['invalid-rule', '名前・条件・対象の版を確認してください。空白だけの条件は使えません。'],
  ['invalid-input', 'サンプルは 1～4096 文字で入力してください。'],
  ['conflict', '同名のルールがあるか、別の編集があります。保存済みの内容を読み直してください。'],
  ['limit', '保存上限に達しています。'], ['read-only', '読み取り専用です。'],
  ['write-failed', '保存結果を確認できません。もう一度読み込んでください。'],
  ['no-match', '一致する有効なルールはありません'], ['suggested', '推薦候補が 1 件あります'],
  ['ambiguous', '複数の候補に一致しました。利用できる候補が 1 件でも自動では選びません。'],
  ['unavailable', '候補を利用できません'],
])
const reason = key => reasons.get(key) ?? '読み込みに失敗しました。設定とアクセス権を確認してください。'
const empty = { id: '', version: 0, mode: 'contains', text: '', preset: '', pin: '' }

function Condition({ rule }) {
  return <span>{rule.id} · v{rule.version}　「{rule.text}」{rule.mode === 'contains' ? 'を' : ''}{modes.get(rule.mode)}
    {' → '}{rule.preset} <code>{rule.pin.slice(0, 10)}</code></span>
}

function Result({ result }) {
  return <div role="status">
    <p>保存済みルールのプレビューです。実際に採用されたプリセットは未確認です。</p>
    <strong>{reason(result.status)}{result.candidate && '：' + result.candidate}</strong>
    {result.matches.map(({ rule, tools, reason: status }) =>
      <div className="prp-item" key={rule.id}>
        <Condition rule={rule}/>
        <div>{status !== 'matched' ? reason(status) :
          '登録版に一致 · 有効な標準ツールモジュール：' + (tools.join('、') || '該当なし')}</div>
      </div>)}
    <p>新規会話の既定モデル：{result.defaultModel || '未取得'}。会話ごとのモデルや実行権限は判定しません。</p>
    <p>現在の会話・既定は変更しません。利用する場合は通常のプリセット選択画面で確認してください。</p>
  </div>
}

function Editor({ remote, canWrite }) {
  const [state, setState] = useState()
  const [draft, setDraft] = useState(empty)
  const [sample, setSample] = useState('')
  const [result, show] = useState()
  const [busy, setBusy] = useState(false)
  const [notice, notify] = useState('')
  const writable = canWrite && state?.writable
  const generation = useRef(0)

  function clearPreview() {
    generation.current++
    show(undefined)
  }
  function edit(value) {
    clearPreview()
    setDraft(value)
  }

  async function run(action) {
    if (busy) return
    setBusy(true)
    notify('')
    clearPreview()
    const turn = generation.current
    try { await action(() => turn === generation.current) }
    catch (error) { if (turn === generation.current) notify(reason(error?.message)) }
    finally { setBusy(false) }
  }

  function choose(id) {
    notify('')
    edit({ ...draft, preset: id, pin: '' })
    if (id) run(async current => {
      const option = await inspect(remote, state, id)
      if (!current()) return
      if (option.reason) throw new Error(option.reason)
      edit({ ...draft, preset: id, pin: option.pin })
    })
  }

  function refresh() {
    if (busy || !draft.preset) return
    edit({ ...draft, pin: '' })
    return run(async current => {
      const { state: fresh, pin } = await refreshTarget(remote, state, draft.preset)
      if (!current()) return
      setState(fresh)
      edit({ ...draft, pin })
    })
  }

  function checkSample() {
    return run(async current => {
      const value = await preview(remote, sample, state)
      if (current()) show(value)
    })
  }

  function commit(row, disable = false) {
    if (!writable) return
    run(async () => {
      const next = await save(remote, state, row, disable)
      setState(next)
      edit(empty)
      notify(disable ? 'ルールを無効にしました。' : 'ルールを保存しました。')
    })
  }

  return <section className="tb-prp" onKeyDown={event => event.stopPropagation()}>
    <style>{`
      .tb-prp{font-size:14px;line-height:1.65;overflow-wrap:anywhere;max-width:760px}
      .tb-prp h2{font-size:21px;margin:0 0 6px}.tb-prp h3{font-size:16px;margin:0 0 9px}
      .tb-prp p{font-size:13px;margin:5px 0 12px;opacity:.83}
      .tb-prp fieldset{min-width:0;border:0;padding:0;margin:12px 0}
      .tb-prp :is(input,textarea,select,button){background:transparent;color:inherit;padding:7px 11px;border:1px solid #828fa97a;border-radius:7px;font:inherit;box-sizing:border-box}
      .tb-prp :is(input,textarea,select){width:100%;margin-top:3px}
      .tb-prp button{cursor:pointer}.tb-prp button:disabled{opacity:.5;cursor:default}
      .tb-prp .prp-primary{background:#3256ce;border-color:#3256ce;color:#fff;font-weight:600}
      .tb-prp .prp-box{padding:16px;border:1px solid #8593b05c;border-radius:12px;margin-top:14px}
      .tb-prp .prp-row{display:flex;gap:9px;align-items:center;flex-wrap:wrap;margin:8px 0}
      .tb-prp label{min-width:120px;flex:1;font-size:13px}
      .tb-prp .prp-item{padding:9px 0;border-top:1px solid #8390ab44}
      .tb-prp .prp-item>div{font-size:13px;opacity:.88}
      .tb-prp [role=status]{padding:12px;background:#587eee14;border-radius:9px}
      .tb-prp summary{cursor:pointer}.tb-prp code{font-size:12px}
    `}</style>
    <h2>プリセットの推薦ルール</h2>
    <p>手入力のサンプルだけを照合します。モデルやツールは実行しません。ルールと直近 8 版の履歴はこの DSH プロファイルに保存されます。秘密は入力しないでください。</p>
    <button type="button" disabled={busy} onClick={() => run(async () => {
      setState(await load(remote))
      edit(empty)
    })}>{state ? '保存済みの内容を読み直す' : 'このプロファイルのルールを開く'}</button>
    {notice && <p role="alert">{notice}</p>}
    {state && <fieldset disabled={busy}>
      {!writable && <p>読み取り専用です。保存や無効化はできません。</p>}
      <section className="prp-box">
        <h3>保存済み · {latest(state.history).length} / 12</h3>
        {latest(state.history).map(rule => <div className="prp-item" key={rule.id}>
          <Condition rule={rule}/>
          <div className="prp-row">
            <span>{rule.enabled ? '有効' : '無効'}</span>
            <button type="button" disabled={!writable} onClick={() => {
              const { enabled, ...value } = rule
              edit(value); notify('')
            }}>編集</button>
            {rule.enabled && <button type="button" disabled={!writable} onClick={() => commit(rule, true)}>無効化</button>}
          </div>
          <details><summary>版履歴</summary>
            {state.history.filter(row => row.id === rule.id).map(row =>
              <div key={row.version}>{row.enabled ? '有効' : '無効'} · <Condition rule={row}/></div>)}
          </details>
        </div>)}
      </section>
      {writable && <section className="prp-box">
        <h3>{draft.version ? 'ルールを編集' : 'ルールを作成'}</h3>
        <div className="prp-row">
          <label>ルール名<input maxLength={32} disabled={!!draft.version} autoComplete="off" value={draft.id}
            onChange={e => edit({ ...draft, id: e.target.value })}/></label>
          <label>一致条件<select value={draft.mode} onChange={e => edit({ ...draft, mode: e.target.value })}>
            {[...modes].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select></label>
        </div>
        <div className="prp-row">
          <label>照合する文字列<input maxLength={96} value={draft.text} autoComplete="off"
            onChange={e => edit({ ...draft, text: e.target.value })}/></label>
          <label>登録プリセット<select value={draft.preset} onChange={e => choose(e.target.value)}>
            <option value="">選択してください</option>
            {draft.preset && !state.options.has(draft.preset) && <option disabled value={draft.preset}>{draft.preset}（未登録）</option>}
            {[...state.options.values()].map(option => <option key={option.id} value={option.id} disabled={!!option.reason}>
              {option.id}{option.reason ? ' · ' + reason(option.reason) : ''}
            </option>)}
          </select></label>
        </div>
        <p>大文字と小文字を区別します。正規表現は使いません。{draft.preset && '対象版：' + (draft.pin.slice(0, 10) || '未確認')}</p>
        <div className="prp-row">
          <button type="button" className="prp-primary" disabled={!draft.pin}
            onClick={() => commit(draft)}>保存して有効化</button>
          {draft.preset && <button type="button" onClick={refresh}>最新の版を確認</button>}
          {draft.version > 0 && <button type="button" onClick={() => edit(empty)}>編集をやめる</button>}
        </div>
      </section>}
      <section className="prp-box">
        <h3>保存したルールを試す</h3>
        <label>サンプル入力（保存・送信しません）
          <textarea rows={3} maxLength={4096} value={sample} spellCheck={false} autoComplete="off"
            onChange={e => { setSample(e.target.value); clearPreview(); notify('') }}/>
        </label>
        <div className="prp-row">
          <button type="button" className="prp-primary" disabled={!sample.trim()}
            onClick={checkSample}>実行せずに確認</button>
        </div>
        {result && <Result result={result}/>}
      </section>
    </fieldset>}
  </section>
}

// The extension is opt-in and its settings seat disappears with owner access.
// A profile without this capability must not prevent Web startup.
export const inject = []
export function apply(ctx) {
  ctx.inject(['slots', 'remoteAccess', 'remote', 'remote.settings', 'remote.agentPresets', 'remote.pluginInventory'], scope => {
    scope.remoteAccess.whenAccess('settings/describe', () =>
      scope.slots.inject('settings.section', () => scope.slots.register({
        name: 'settings.section', id: namespace, order: 21, label: () => 'プリセット推薦',
      }, function Section({ useRemoteAccess }) {
        const roster = useRemoteAccess('agentPresets/list')
        const details = useRemoteAccess('agentPresets/read')
        const tools = useRemoteAccess('pluginInventory/list')
        const write = useRemoteAccess('settings/update')
        return roster && details && tools ? <Editor remote={scope.remote} canWrite={write}/> : null
      })))
  })
}
