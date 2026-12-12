import React, { useEffect, useState } from 'react'
import { compare, routes, logins, locations, stops, maxSites } from './targets.js'
import css from './panel.css'

const id = 'tobkiri-browser-target-check'
const label = 'ブラウザーの対象比較'
const empty = { route: '', login: '', location: '', stop: '', base: '', sites: '' }
const fields = [
  ['route', '比較する方式', routes],
  ['login', 'ログインの希望', logins],
  ['location', '想定する端末', locations],
  ['stop', '必要な止め方', stops],
]

function Icon({ size }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="2"/>
    <path d="M3 9h18m-14 5 2 2 3-4m3 2h2"/>
  </svg>
}

export const inject = []
export function apply(ctx) {
  ctx.inject(['slots', 'connection'], scope => {
    // This DSH page check has no bearing on browser identity or authority.
    let current = true
    const permitted = () => {
      const base = globalThis.__DSH_REMOTE_ACCESS__
      return current && base?.type === 'baseline' && base.owner === true && scope.connection.isLoopback === true
    }
    if (!permitted()) return
    scope.on('connection/reset', () => { current = false })
    const api = { permitted, reset: fn => scope.on('connection/reset', fn) }
    scope.slots.inject('main', () => scope.slots.register({
      name: 'main', key: id, inject: () => ({ api }),
    }, Panel))
    scope.slots.inject('sidebar.panellist', () => scope.slots.register({
      name: 'sidebar.panellist', id, order: 17, label: () => label,
    }, Icon))
  })
}

function Findings({ result, narrow }) {
  if (result.error) return <p role="alert" className="tbt-note">{result.error}</p>
  return <div className="tbt-result">
    <h2 role="status">{result.headline}</h2>
    <p>入力した基準：<bdi>{result.base}</bdi></p>
    <p>候補 {result.rows.length} 行中、範囲外 {result.excluded} 行。これは実際の許可ではありません。</p>
    <ul>{result.rows.map(({ site, reason, outside }, i) => <li key={i} data-outside={outside}>
      <bdi>{site}</bdi><strong>{reason}</strong>
    </li>)}</ul>
    {result.excluded > 0 && <button type="button" onClick={narrow}>範囲外の行を入力欄から外す</button>}
    {result.mismatch.map(s => <p key={s} className="tbt-note">{s}</p>)}
    <dl>
      <dt>止め方の限界</dt><dd>{result.boundary}</dd>
      <dt>対象と開始時点</dt><dd>{result.target} {result.timing}</dd>
      <dt>渡り得る情報</dt><dd>{result.data}</dd>
    </dl>
    <p>実際の端末・対象ブラウザー・ログイン状態・最終接触時刻は調べていません。条件を変えたら再比較してください。</p>
  </div>
}

function Panel({ api }) {
  const [plan, setPlan] = useState(empty)
  const [result, show] = useState(null)
  const [reset, disable] = useState(false)
  useEffect(() => api.reset(() => { setPlan(empty); show(null); disable(true) }), [api])
  if (reset || !api.permitted()) return <p role="status">DSH の接続が変わりました。再読み込みしてください。</p>

  function change(next) {
    show(null)
    setPlan(next)
  }
  // Do not retain credentials, query strings, fragments or whole page paths as input.
  function siteField(key, value) {
    const invalid = (key === 'base' && value.includes('\n')) || value.split('\n').some(s => {
      if (/[^A-Za-z0-9.:/-]/.test(s)) return true
      const path = s.replace(/^https:\/\//i, '').replace(/\/$/, '')
      return path.includes('/')
    })
    if (invalid) {
      setPlan({ ...plan, [key]: '' })
      show({ error: 'ページのパスや追加情報は入力できません。対象欄を空にしました。' })
    } else change({ ...plan, [key]: value })
  }
  const input = key => ({
    value: plan[key], autoComplete: 'off', spellCheck: false, autoCapitalize: 'none',
    onChange: e => siteField(key, e.target.value),
    onDrop: e => { e.preventDefault(); e.stopPropagation() },
  })
  function narrow() {
    const sites = plan.sites.split('\n').filter((_, i) => result.rows[i]?.outside === false).join('\n')
    change({ ...plan, sites })
  }

  return <section className="tbt-panel" aria-label={label}>
    <style>{css}</style>
    <div>
      <small>DSH bb6cdc38　/　接続前の条件整理</small>
      <h1>{label}</h1>
      <p className="tbt-note">実際の接続や停止はできません。比較する方式では、指定サイトだけへの制限や権限の即時失効を保証できません。</p>
      <p>選ぶのは予定と希望だけです。設定を読み取ったり変更したりせず、この画面の中で比較します。</p>
      <div className="tbt-grid">
        {fields.map(([key, title, options]) => <label key={key}>
          <strong>{title}</strong>
          <select value={plan[key]} onChange={e => change({ ...plan, [key]: e.target.value })}>
            <option value="">選択してください</option>
            {Object.entries(options).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
          {plan[key] && <small>{options[plan[key]]}</small>}
        </label>)}
      </div>
      <h2>サイトの範囲</h2>
      <p>HTTPS のホストとポートだけを入力します。サブドメインやポートが違えば別の範囲です。接続先の管理 URL、ページのパス、認証情報は入力しないでください。</p>
      <label><strong>基準にしたいオリジン（1 件）</strong>
        <textarea rows={1} {...input('base')} placeholder="https://docs.example.invalid" maxLength={270}/>
      </label>
      <label><strong>利用候補（1 行に 1 件、最大 {maxSites} 行）</strong>
        <textarea {...input('sites')} rows={4} placeholder={'https://docs.example.invalid\nhttps://docs.example.invalid:8443'} maxLength={2200}/>
      </label>
      <nav>
        <button type="button" onClick={() => { if (api.permitted()) show(compare(plan)) }}>入力した条件を比較</button>
        <button type="button" onClick={() => change(empty)}>入力と結果を消す</button>
      </nav>
      {result && <Findings result={result} narrow={narrow}/>}
    </div>
  </section>
}
