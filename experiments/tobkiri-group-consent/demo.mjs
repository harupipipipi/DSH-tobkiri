// The only input is a choice between fixed synthetic examples. No file,
// prompt text, URL, identity, credentials or recipient is accepted from stdin.
import { createInterface } from 'node:readline'
import { exercise } from './test/host.mjs'

const terminal = createInterface({ input: process.stdin, terminal: false })
const replies = terminal[Symbol.asyncIterator]()
async function ask(prompt) {
  console.log(prompt)
  const { value } = await replies.next()
  return value?.trim() ?? ''
}
const print = console.log
const ai = { kind: 'ai', id: 'tobkiri' }

async function walkthrough(host, restart) {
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
  await fresh(anna, 'post', { mutation: 'second', text: '@Tobkiri タイトルを短くしたい。' })
  await fresh(anna, 'post', { mutation: 'third', text: '日付の位置も見直したい。' })
  const transcript = await fresh(anna, 'read', { after: 0 })
  for (const m of transcript.messages) print(m.sequence + ' · ' + m.label + '：' + m.text)
  print('本文の @ はただの文字。相談票 0 件。モデル未接続。')
  const chosen = await ask('Anna：自分の発言を1つ選択（未送信の相談票）。2 または 3、空欄で選択なし。')
  if (chosen === '2' || chosen === '3') {
    const messageIds = [transcript.messages[Number(chosen) - 1].id]
    const view = await fresh(anna, 'preview', { messageIds, targets: [ai] })
    print('対象：' + view.target + ' / 範囲：選んだこの1件のみ「' + view.messages[0].text + '」')
    if (await ask('Anna：この未送信票を試験用に記録しますか？ [y/N]') === 'y') {
      const saved = await fresh(anna, 'confirm', { ticket: view.ticket })
      print('相談票 ' + saved.id + ' · ' + saved.state + '（AIの実行IDではありません）')
    }
  }
  const next = await restart()
  const own = await next.fresh(next.anna, 'receipts')
  print('再起動後：相談票 ' + own.length + ' 件。再送なし。')
  if (await ask('Anna：参加を撤回し、新しい読み出しを両方向で止めますか？ [y/N]') === 'y') {
    const me = await next.status(next.anna)
    await next.call(next.anna, 'withdraw', { revision: me.revision, memberId: me.memberId })
    const visible = await next.fresh(next.ann, 'read', { after: 0 })
    print('Ann が再取得できる発言者：' + visible.messages.map(m => m.label).join('、'))
    print('Anna の参加状態：' + (await next.status(next.anna)).state)
  }
}
try { await exercise(walkthrough) }
finally { terminal.close(); print('終了。試験用のデータは保持しません。') }
