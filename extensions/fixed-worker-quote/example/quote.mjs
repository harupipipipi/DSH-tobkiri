import { createInterface } from 'node:readline/promises'
import { fixture, optIn } from './runtime.mjs'

// Single-purpose offline entry point, never installed into an existing profile.
const raw = process.argv.slice(2)
if (raw.length !== 4 || raw.some(n => !/^(0|[1-9][0-9]{0,6})$/.test(n))) {
  console.error('Usage: node example/quote.mjs INPUT_TOKENS OUTPUT_TOKENS INPUT_MILLI_USD_PER_MILLION OUTPUT_MILLI_USD_PER_MILLION')
  process.exitCode = 2
} else {
  const [inputTokens, outputTokens, inputRate, outputRate] = raw.map(Number)
  const input = { inputTokens, outputTokens, inputRate, outputRate }
  const reader = createInterface({ input: process.stdin, output: process.stdout })
  let once = false
  const session = await fixture({
    config: optIn,
    async answer({ reason, signal }) {
      if (once || !process.stdin.isTTY || !process.stdout.isTTY) return 'unavailable'
      once = true
      const result = await reader.question(reason + '\n実行する場合だけ YES と入力してください: ', { signal })
      return result === 'YES' ? 'allowed-once' : 'rejected'
    },
  })
  try {
    const result = await session.invoke(input)
    const [receipt] = session.instance.audit()
    if (receipt) console.log(JSON.stringify(receipt))
    if (result.isError) {
      const { status, dispatched } = receipt ?? {}
      let message = '試算結果を確認できません。'
      if (dispatched === false) {
        message = status === 'approval-cancelled' || status === 'cancelled-before-dispatch'
          ? '合成Workerに渡す前に取り消されました。' : '今回は合成Workerに渡していません。'
      } else if (dispatched === true) {
        if (status === 'authentication-refused') message = '合成Workerが認証を拒否しました。'
        else if (status === 'cancelled-unknown') message = '受け渡し後に中止の通知を受けました。試算結果は不明です。'
        else message = '受け渡し後の試算結果は不明です。'
      }
      console.error(message + '再実行はしません。')
      process.exitCode = 1
    } else {
      const n = result.value.microUsd
      console.log('仮の見積額: ' + n + ' micro-USD (' + (n / 1000000).toFixed(6) + ' USD)。課金はありません。')
    }
  } finally {
    reader.close()
    await session.close()
  }
}
