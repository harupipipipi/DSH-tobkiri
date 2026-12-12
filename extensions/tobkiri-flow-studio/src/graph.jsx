import React from 'react'
import { kinds, operations } from './flow.js'

const type = value => value === 'number' ? '数値' : '文字'
const describe = k => [k.input && type(k.input) + (k.multiple ? '×2〜4' : ''), k.output && type(k.output)]
  .filter(Boolean).join(' → ')

// Keep long connections outside intermediate cards. Separate arrowheads reflect
// the order of the inputs, including when a connection skips several layers.
function connector(a, target, sourceIndex, count, width) {
  const start = a.y + 66, bottom = target.y
  const x = target.x + (sourceIndex - (count - 1) / 2) * 34
  const middle = (start + bottom) / 2
  if (bottom - start === 26) return { x, path:
    `M${a.x} ${start} C${a.x} ${middle} ${x} ${middle} ${x} ${bottom}` }
  const sign = a.x >= width / 2 ? 1 : -1
  const side = sign > 0 ? width - 5 : 5
  const turn = sign * 6
  const top = start + 13, end = bottom - 13
  return { x, path: `M${a.x} ${start} Q${a.x} ${top} ${a.x + turn} ${top}
    H${side - turn} Q${side} ${top} ${side} ${top + 6}
    V${end - 6} Q${side} ${end} ${side - turn} ${end}
    H${x + turn} Q${x} ${end} ${x} ${bottom}` }
}

export function Graph({ graph, choose, selected, locked }) {
  const layers = []
  for (const n of graph.nodes) (layers[graph.depth.get(n.id)] ??= []).push(n)
  const width = Math.max(2, ...layers.map(row => row.length)) * 190
  const height = layers.length * 92
  const points = new Map()
  layers.forEach((row, y) => row.forEach((n, i) => points.set(n.id, {
    x: (width - row.length * 190) / 2 + (i + .5) * 190, y: y * 92 + 10,
  })))
  return <div className="tfs-scroll" role="group" aria-label="接続グラフ">
    <div className="tfs-graph" style={{ width, height }}>
      <svg width={width} height={height} aria-hidden="true">
        {graph.edges.map(e => {
          const a = points.get(e.from), b = points.get(e.to)
          const inputs = graph.edges.filter(edge => edge.to === e.to)
          const { x, path } = connector(a, b, inputs.indexOf(e), inputs.length, width)
          const active = e.from === selected || e.to === selected
          return <g key={e.from + ':' + e.to} className={active ? 'tfs-highlight' : ''}>
            <path d={path} fill="none" stroke="currentColor" strokeWidth={active ? 2 : 1.5}/>
            <path d={'M' + (x - 4) + ' ' + (b.y - 6) + ' l4 6 4 -6Z'} fill="currentColor"/>
          </g>
        })}
      </svg>
      {layers.flat().map(n => {
        const spec = kinds[n.kind], pos = points.get(n.id)
        return <button key={n.id} type="button" style={{ left: pos.x - 84, top: pos.y }}
          data-node={n.id} aria-pressed={selected === n.id} disabled={locked} onClick={() => choose(n.id)}>
          <strong>{spec.label}</strong><small>{n.id} · {describe(spec)}</small>
        </button>
      })}
    </div>
  </div>
}

export function Inspector({ model, selected, effective, edit, editing, stage }) {
  const shown = effective ? model.effective : model.base
  const node = shown.nodes.find(n => n.id === selected)
  if (!node) return <p>ノードを選択してください。</p>
  const { id, kind, role, allow } = node
  const spec = kinds[kind]
  const sources = shown.edges.filter(e => e.to === id)
  const options = shown.nodes.filter(n => n.id !== id && kinds[n.kind].output === spec.input)
  const next = shown.edges.filter(e => e.from === id).map(e => e.to)
  const actions = model.definition.changes.actions
  const order = Math.min(9999, (actions.at(-1)?.order ?? 0) + 10)
  function update(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    edit(d => {
      const n = d.nodes.find(n => n.id === id)
      if (kind === 'text') n.value = form.get('value')
      if (kind === 'number') n.value = Number(form.get('value'))
      if (kind === 'join') n.separator = form.get('separator')
      const inputs = form.getAll('from')
      d.edges.filter(e => e.to === id).forEach((link, i) => { link.from = inputs[i] })
    })
  }
  function add(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget), op = form.get('op')
    const change = { id: 'm-' + crypto.randomUUID().slice(0, 12), role, op, order: Number(form.get('order')) }
    if (op !== 'remove') change.kind = form.get('kind')
    edit(d => d.changes.actions.push(change), true)
  }
  return <aside>
    <h2>{spec.label}</h2>
    <small>ID　{id}　{role && '役割　' + role}</small>
    <p>入力　{sources.map(e => e.from).join('、') || 'なし'}<br/>出力先　{next.join('、') || 'なし'}</p>
    {!effective ? <form onSubmit={update} onChange={() => stage('node')} onReset={() => stage('')}>
      <fieldset disabled={editing === 'change'}>
      {sources.map((e, i) => <label key={i}>接続元 {i + 1}
        <select name="from" defaultValue={e.from}>{options.map(n =>
          <option key={n.id} value={n.id}>{n.id} · {kinds[n.kind].label}</option>)}</select>
      </label>)}
      {(kind === 'text' || kind === 'number') && <label>設定値
        <input required name="value" type={kind} maxLength={64} defaultValue={node.value}/>
      </label>}
      {kind === 'join' && <label>区切り<select name="separator" defaultValue={node.separator}>
        <option value="space">空白</option><option value="line">改行</option><option value="none">なし</option>
      </select></label>}
      <button>設定を反映</button>
      {editing === 'node' && <button type="reset">入力を取り消す</button>}
      </fieldset>
    </form> : <p>{node.value !== undefined && <bdi>{node.value}</bdi>}　変更後の定義は読取専用です。</p>}
    {!effective && (allow?.length ? <form onSubmit={add} onChange={() => stage('change')} onReset={() => stage('')}>
      <fieldset disabled={editing === 'node'}>
      <h3>役割「{role}」への変更</h3>
      <label>操作<select name="op">{allow.map(key => <option key={key} value={key}>{operations[key]}</option>)}</select></label>
      <label>ステップ（削除時は無視）
        <select name="kind" defaultValue={kind}>
          {Object.entries(kinds).filter(([, k]) => k.patch && k.input === spec.input).map(([key, k]) =>
            <option key={key} value={key}>{k.label}</option>)}
        </select>
      </label>
      <label>変更順<input name="order" type="number" required min="1" max="9999" defaultValue={order}/></label>
      <button>変更を追加</button>
      {editing === 'change' && <button type="reset">入力を取り消す</button>}
      </fieldset>
    </form> : <small>このノードは差し替えを許可していません。</small>)}
  </aside>
}

export function Actions({ actions, remove }) {
  return !actions.length ? <small>変更なし</small> : <ol>
    {actions.map(a => <li key={a.id}><div className="tfs-line">
      <span>{a.order}　{a.role} · {operations[a.op]} {a.kind && kinds[a.kind].label}<small>{a.id}</small></span>
      {remove && <button type="button" onClick={() => remove(a.id)}>変更を外す</button>}
    </div></li>)}
  </ol>
}
