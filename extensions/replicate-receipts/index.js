import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { catalog, labels, maxChecks, observe, reasons, receipts, request, terminal } from './protocol.js'

const ok = text => ({ kind: 'success', text })
const error = text => ({ kind: 'error', text })
const denied = () => error('会話・接続先・権限または受付を確認できません。')
const usage = '/rpred plan <登録名> <1行のテキスト> ｜ /rpred show ｜ /rpred discard'
const budget = `作成1回・照合${maxChecks}回・取消要求1回まで。自動再試行なし。料金上限は保証しません。`
const spent = '未確定の受付があります。/rpred show で確認してください。'
const name = 'rpred'

function describe(route) {
  const ref = route.model + ':' + route.version
  const kind = route.kind === 'public' ? '公開版' :
    `deployment ${route.deployment} #${route.release}（登録情報のみ・送信不可）`
  return `${route.alias}｜${kind} ${ref}\n入力：${route.field} ／ 出力：application/json ${route.output} ／ 期限：${route.seconds}秒`
}

function display(row) {
  const lines = [
    `Replicate ／ ${row.account} ／ 受付 ${row.call}`, describe(row.route),
    `予測ID：${row.prediction ?? '未確認'} ｜ ${labels[row.state]}${row.reason ? '：' + reasons[row.reason] : ''}`,
    `照合 ${row.checks}/${maxChecks}・取消要求枠 ${row.cancel ? '使用済み' : '未使用'}`,
  ]
  if (row.state === 'completed') lines.push('成果物（application/json）：' + JSON.stringify(row.output))
  if (!terminal(row)) {
    if (Date.now() >= row.requested + row.route.seconds * 1000) {
      lines.push('ローカル期限超過。外部の終状態は未確認です。')
    }
    if (row.cancel) lines.push('取消は未確認です。')
    if (!row.prediction) lines.push('再送禁止。登録先での確認が必要です。')
    else {
      if (row.checks < maxChecks) lines.push('/rpred refresh ' + row.call)
      else lines.push('照合上限です。登録先での確認が必要です。')
      if (!row.cancel) lines.push('/rpred cancel ' + row.call)
    }
  }
  return lines.join('\n')
}

// Aborting the caller or timing out stops this wait, not the prediction.
// An uncooperative Host cannot publish a second, late result.
async function once(exchange, wire, signal) {
  signal.throwIfAborted()
  let reject
  const stopped = new Promise((_, fail) => { reject = fail })
  const stop = () => reject(Error('interrupted'))
  signal.addEventListener('abort', stop, { once: true })
  try {
    return await Promise.race([stopped, exchange(wire, signal)])
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

/**
 * Mount from a trusted Host plugin injecting commands, sessions, storageDomain.
 * No credential lookup or transport is provided here. The Host owns the
 * immutable account binding and synchronous authorization for every operation.
 */
export async function registerPredictionReceipts(ctx, config, { authorize, exchange }) {
  const { account, routes } = catalog(config)
  if (typeof authorize !== 'function' || typeof exchange !== 'function') throw Error('Missing Replicate Host')
  const domain = await ctx.storageDomain.open(receipts)
  const table = domain.table('calls')
  const staging = new Map()
  const lifetime = new AbortController()
  let busy
  let audience

  function discard(id) {
    clearTimeout(staging.get(id)?.timer)
    staging.delete(id)
  }

  ctx.on('session/disposed', session => {
    // The same Session object can be re-entered. Object equality alone cannot
    // make a late result belong to that later attachment.
    if (audience === session) audience = undefined
    if (staging.get(session.id)?.agent.session === session) discard(session.id)
  })
  ctx.effect(() => async () => {
    lifetime.abort()
    for (const id of staging.keys()) discard(id)
    await busy
    await domain.close()
  })

  async function handle({ agent, rawInput, signal }) {
    const session = agent.id
    const created = agent.session.header.createdAt
    if (!Number.isSafeInteger(created) || created < 0 || typeof session !== 'string') return denied()
    const live = () => !signal.aborted && !lifetime.signal.aborted && agent.status === 'idle' &&
      session === agent.session.id && ctx.sessions.get(session) === agent.session
    const allowed = (route, action) => live() && routes.some(r => isDeepStrictEqual(r, route)) &&
      authorize({ session, created, account, route: Object.freeze({ ...route }), action }) === true
    if (!live() || rawInput.length > 1200 || !session || session.length > 160) return denied()
    const input = rawInput.trimStart()
    if (input === 'discard') {
      discard(session)
      return ok('未送信のプランを破棄しました。既存の予測は取り消しません。')
    }
    const rows = Array.from(table.entries(), ([key, row]) => {
      if (row.call !== key) throw Error('Invalid receipt key')
      return row
    })
    const here = rows.filter(r => r.session === session && r.created === created)
    const unresolved = here.some(r => !terminal(r))

    if (!input) {
      const list = routes.filter(r => allowed(r, 'list'))
      return list.length ? ok([`Replicate ／ ${account}（登録情報・通信なし）`, ...list.map(describe), budget, usage].join('\n')) : denied()
    }
    if (input === 'show' || input.startsWith('show ')) {
      const records = here.filter(r => r.account === account && allowed(r.route, 'show') &&
        (input === 'show' || input === 'show ' + r.call))
      if (!records.length) return error('表示できる受付はありません。')
      // Stable sort: break equal timestamps by the reverse table order, not
      // by the random receipt number or the oldest inserted entry first.
      const ordered = records.reverse().sort((a, b) =>
        Number(terminal(a)) - Number(terminal(b)) || b.requested - a.requested)
      return ok('保存した受付（通信なし・直近3件まで）\n' + ordered.slice(0, 3).map(display).join('\n\n'))
    }
    if (input === 'plan' || input.startsWith('plan ')) {
      discard(session)
      if (unresolved) return error(spent)
      const [, alias, text] = /^plan ([a-z][a-z0-9-]{0,30}) ([^\u0000-\u001f\u007f\u2028\u2029]+)$/u.exec(input) ?? []
      const route = routes.find(r => r.alias === alias)
      if (!route || !text?.trim() || !text.isWellFormed() || Buffer.byteLength(text) > 1024 ||
        /[a-z][a-z0-9+.-]*:\/\/|(?:data|file):/i.test(text)) return error(usage + '（URL不可、最大1024バイト）')
      if (!allowed(route, 'plan')) return denied()
      if (route.kind !== 'public') return error(describe(route) + '\n作成時に版を固定できないため送信しません。')
      if (staging.size >= 32 || table.size >= 256) return error('受付の保存上限です。')
      const call = randomBytes(12).toString('hex')
      const timer = setTimeout(() => discard(session), 120000).unref()
      staging.set(session, { agent, route, call, text, until: Date.now() + 120000, timer })
      return ok([`未送信：Replicate ／ ${account}`, describe(route),
        `指定した1行（${Buffer.byteLength(text)}バイト）のみ。数値結果は会話に記録されます。`,
        budget, '120秒以内に確定：/rpred submit ' + call, '破棄：/rpred discard'].join('\n'))
    }

    const [, action, call] = /^(submit|refresh|cancel) ([a-f0-9]{24})$/.exec(input) ?? []
    if (!action) return error(usage)
    let row
    let text
    let until
    let prior
    if (action === 'submit') {
      const plan = staging.get(session)
      if (!plan || call !== plan.call) return denied()
      discard(session) // consume before any await, including failed authorization
      if (unresolved) return error(spent)
      if (plan.agent !== agent || Date.now() >= plan.until ||
          table.get(call) || table.size >= 256 || !allowed(plan.route, action)) return denied()
      text = plan.text
      until = plan.until
      row = { account, session, created, call, route: plan.route, requested: Date.now(),
        prediction: null, checks: 0, cancel: false, ran: false, output: null }
    } else {
      const saved = here.find(r => r.call === call && r.account === account)
      if (!saved?.prediction || terminal(saved) || !allowed(saved.route, action)) return denied()
      if (action === 'refresh' && saved.checks >= maxChecks) return error('照合上限です。')
      if (action === 'cancel' && saved.cancel) return error('取消要求枠を使用済みです。照合してください。')
      prior = saved
      row = { ...saved, checks: saved.checks + Number(action === 'refresh'), cancel: saved.cancel || action === 'cancel' }
    }

    // Persist intent and debit this slot before touching the Host. On crash or
    // lost response the record stays unknown. It is never a queue for replay.
    row = { ...row, state: 'unknown', reason: 'pending' }
    await table.put(call, row)
    if (!allowed(row.route, action) || (action === 'submit' &&
        Date.now() >= Math.min(until, row.requested + row.route.seconds * 1000))) {
      // Nothing has been handed to the Host; unlike a lost reply this is a
      // known non-attempt. Preserve the previous poll/cancel allowance.
      await table.put(call, prior ?? { ...row, state: 'unsent', reason: null })
      return error('権限または期限を再確認できないため、送信しませんでした。')
    }
    const stop = AbortSignal.any([signal, lifetime.signal, AbortSignal.timeout(10000)])
    let next
    try {
      const wire = { ...request(row, action, text), account, call }
      const reply = await once(exchange, wire, stop)
      stop.throwIfAborted()
      next = observe(row, action, reply, id => rows.some(r => r.prediction === id))
    } catch {
      next = { ...row, reason: 'offline' }
    }
    await table.put(call, next)
    if (!allowed(next.route, 'show')) return denied()
    if (action === 'cancel' && next.state !== 'canceled') return error('取消を確認できません。\n' + display(next))
    return ['queued', 'running', 'completed', 'canceled'].includes(next.state) ? ok(display(next)) : error(display(next))
  }

  // One host, one durable domain owner. Reject, never queue, a racing command.
  ctx.commands.register({
    name, definitionId: 'tobkiri/replicate-receipts', recordInput: false,
    description: 'Replicate の単発予測を確認・追跡（登録先のみ）',
    input: { hint: 'plan / submit / show / refresh / cancel / discard' },
    handler(invocation) {
      if (busy || lifetime.signal.aborted) return error('操作中または停止中です。')
      audience = invocation.agent.session
      busy = Promise.resolve().then(() => handle(invocation))
        .catch(() => error('受付を確認できません。再送せず /rpred show で確認してください。'))
        .then(result => audience === invocation.agent.session ? result :
          error('操作元の会話が閉じたため結果は非表示です。再送せず /rpred show で確認してください。'))
        .finally(() => { audience = undefined; busy = undefined })
      return busy
    },
  })
}
