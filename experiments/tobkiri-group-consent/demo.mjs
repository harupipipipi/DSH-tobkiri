// The only input is a choice between fixed synthetic examples. No file,
// prompt text, URL, identity, credentials or recipient is accepted from stdin.
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'

const ai = { kind: 'ai', id: 'tobkiri' }

function counts(rows, revision) {
  const current = rows.filter(row => row.revision === revision).length
  return '相談票 ' + rows.length + ' 件。現行版 ' + current + ' 件、旧版 ' + (rows.length - current) + ' 件。すべて未送信。'
}

async function choose(host, posted, ask, print) {
  const me = await host.status(host.anna)
  // Keep the displayed revision across both prompts. Do not silently refresh
  // it if the participants change while the operator is choosing a message.
  const atList = (method, payload = {}) => host.call(host.anna, method, { ...payload, revision: me.revision })
  const { messages } = await atList('read', { after: 0 })
  print('Anna から見た発言（参加版 ' + me.revision + '）')
  for (const m of messages) {
    print(m.sequence + ' · ' + m.label + (m.actor === me.memberId ? '（自分）' : '') + '：' + m.text)
  }
  print('本文の @ はただの文字。' + counts(await atList('receipts'), me.revision) + 'モデル未接続。')

  // Hidden history can leave gaps. A display number is not an array offset.
  const options = messages.filter(m => m.actor === me.memberId && posted.includes(m.id))
  if (!options.length) return
  const numbers = options.map(m => m.sequence).join(' または ')
  const chosen = await ask('Anna：自分の発言を1つ選択（未送信の相談票）。' + numbers + '、空欄で選択なし。')
  const selected = options.find(m => String(m.sequence) === chosen)
  if (!selected) return
  const view = await atList('preview', { messageIds: [selected.id], targets: [ai] })
  print('対象：' + view.target + ' / 参加版 ' + view.revision +
    ' / 範囲：自分の発言 ' + selected.sequence + ' のみ「' + view.messages[0].text + '」')
  if (await ask('Anna：この未送信票を試験用に記録しますか？ [y/N]') !== 'y') return
  const saved = await atList('confirm', { ticket: view.ticket })
  print('相談票 ' + saved.id + ' · ' + saved.state + ' · 参加版 ' + saved.revision + '（AIの実行IDではありません）')
}

export async function walkthrough(host, restart, ask, print) {
  const { ann, anna, fresh, status } = host
  print('合成試験専用｜人間操作を1台で順番に確認します。実際の人・AI・共有サービスには接続しません。')
  if (await ask('Ann（進行役）：テストルームに参加しますか？ [y/N]') !== 'y') return
  await fresh(ann, 'consent', { join: true })
  if (await ask('Anna（参加者）：この先の発言を部屋の参加者に共有しますか？ [y/N]') !== 'y') return
  const { request } = await fresh(anna, 'consent', { join: true })
  print('承認前：' + (await status(anna)).state + '。まだ読めません。')
  if (await ask('Ann：Anna の参加を承認しますか？ [y/N]') !== 'y') return
  await fresh(ann, 'approve', { request })
  await fresh(ann, 'post', { mutation: 'first', text: '試作のどこを改善しますか？' })
  const second = await fresh(anna, 'post', { mutation: 'second', text: '@Tobkiri タイトルを短くしたい。' })
  const third = await fresh(anna, 'post', { mutation: 'third', text: '日付の位置も見直したい。' })
  try {
    await choose(host, [second.id, third.id], ask, print)
  } catch (error) {
    if (!['stale', 'expired'].includes(error.message)) throw error
    print('参加版の変更または確認期限切れのため、相談票の記録を中止しました。送信はありません。')
    return
  }
  const next = await restart()
  const current = await next.status(next.anna)
  const own = await next.call(next.anna, 'receipts', { revision: current.revision })
  print('再起動後：' + counts(own, current.revision) + '再送なし。')
  if (await ask('Anna：参加を撤回し、新しい読み出しを両方向で止めますか？ [y/N]') === 'y') {
    const me = await next.status(next.anna)
    await next.call(next.anna, 'withdraw', { revision: me.revision, memberId: me.memberId })
    const visible = await next.fresh(next.ann, 'read', { after: 0 })
    print('Ann が再取得できる発言者：' + visible.messages.map(m => m.label).join('、'))
    print('Anna の参加状態：' + (await next.status(next.anna)).state)
  }
}
// Importing the walkthrough for a fixture never starts the Host or opens stdin.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { exercise } = await import('./test/host.mjs')
  const terminal = createInterface({ input: process.stdin, terminal: false })
  const replies = terminal[Symbol.asyncIterator]()
  async function ask(prompt) {
    console.log(prompt)
    const { value } = await replies.next()
    return value?.trim() ?? ''
  }
  try { await exercise((host, restart) => walkthrough(host, restart, ask, console.log)) }
  finally { terminal.close(); console.log('終了。試験用のデータは保持しません。') }
}
