import { createInterface } from 'node:readline/promises'
import { createCheckpoint, names } from './checkpoint.js'

// Nothing typed at these prompts is evaluated, interpreted as a path, or saved.
export async function run(selection, input, output) {
  const say = text => output.write(text + '\n')
  let session
  try {
    session = await createCheckpoint(selection)
  } catch (error) {
    if (error.message === 'selection') say(`使い方: node cli.js ${names.join(' ')}（固定の合成3件のみ）`)
    else say('準備できません。作成途中の試験用データが残った可能性があります。')
    return 2
  }
  const { plan, planId } = session
  const reader = createInterface({ input, output, historySize: 0 })
  const abort = new AbortController()
  const cancel = () => { session.cancel(); abort.abort() }
  reader.on('close', cancel)
  reader.on('SIGINT', cancel)
  process.once('SIGINT', cancel)
  const timer = setTimeout(cancel, Math.max(0, plan.expires - Date.now()))
  const answer = (verb, id) => reader.question(
    `次に進む場合だけ「${verb} ${id}」と入力（他は取消）:\n`, { signal: abort.signal })
  let result = 1
  try {
    say('合成テキスト3件の差分試験です。コンテナ・実コマンド・作業場所の変更・DSHの承認はありません。')
    say(`計画 ${plan.operation} / ID ${plan.run} / 期限 ${new Date(plan.expires).toISOString()}`)
    say(`上限 ${plan.limits.files}件・各${plan.limits.bytesEach}バイト・実行${plan.limits.executions}回 / 固定差分 ${plan.recipe}`)
    for (const item of plan.manifest) {
      say(`${item.name} (${item.bytes}B) 版 ${item.generation}\n  SHA-256 ${item.sha256}`)
    }
    const review = session.preview(await answer('preview', planId))
    for (const { name, before, after } of review.changes) {
      say(`--- ${name}\n-${before.trimEnd()}\n+${after.trimEnd()}`)
    }
    say('適用先は終了時に削除する試験用JSONコピー1個のみです。元の3件は変更しません。')
    const receipt = await session.apply(review, await answer('copy', review.digest))
    say(`試験コピー更新済み / SHA-256 ${receipt.sha256}`)
    result = 0
  } catch (error) {
    if (session.state === 'unconfirmed') say('更新結果は不明です。再適用しません。')
    else if (error.message === 'expired' || Date.now() >= plan.expires) say('期限切れ。適用しません。')
    else if (error.message === 'not-confirmed' || abort.signal.aborted) say('取消。適用しません。')
    else say('版または確認内容が一致しません。適用を拒否しました。')
  } finally {
    clearTimeout(timer)
    reader.close()
    const cleanup = await session.close()
    process.off('SIGINT', cancel)
    say(cleanup === 'removed' ? '試験データの削除を確認しました。' : '試験データの削除は未確認です。')
    if (cleanup !== 'removed') result = 2
  }
  return result
}

if (import.meta.main) process.exitCode = await run(process.argv.slice(2), process.stdin, process.stdout)
