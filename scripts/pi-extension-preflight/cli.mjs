import { inspect, MAX_BYTES } from './check.mjs'

const usage = 'node cli.mjs --stdin (js|ts) [--json] < 選んだ1件のソース'
const errors = {
  USAGE: usage,
  SIZE: '上限は UTF-8 32 KiB。解析しませんでした。',
  SYNTAX: '文字コード・構文・型の除去を確認できません。解析結果なし。',
  FACTORY: '引数1つ、ブロック本体の default export 関数を確認できません。',
  LIMIT: '確認項目が80件を超えたため、部分的な結果を出しません。',
  INPUT: '標準入力を読み取れませんでした。',
}
const messages = {
  RESERVED: 'DSH 予約名', BUILTIN: '組み込みとの名前・引数差に注意',
  DUPLICATE: '同名候補。Pi 同一拡張は後の定義、DSH 同一スコープは重複拒否',
  SHAPE: 'parameters または直接の execute 関数を確認できない',
  START: '開始（開始理由に差）', SHUTDOWN: '終了（終了理由・解除を要確認）',
  PRE_TOOL: 'ツール実行前（引数・拒否の扱いに差）', POST_TOOL: 'ツール結果（変更の扱いに差）',
  INPUT: '入力（受理時点に差）', BEFORE_AGENT: '開始前（指示・メッセージの扱いを要確認）',
  REQUEST: '送信前処理（対象外）', STREAM: 'ストリーム処理（対象外）',
  UNKNOWN_TOOL: 'ツール名・定義を静的に特定できない',
  UNKNOWN_EVENT: '動的・対象外のイベント、または関数を特定できない',
  IMPORT: '依存先・読み込み時の挙動は未調査', MODULE: '関数外の処理は未調査',
  OPAQUE: '直接登録以外の文。条件分岐・別名・追加の登録等は不明',
  COMMAND: 'コマンド', FLAG: 'フラグ', SHORTCUT: 'キー操作', RENDERER: '表示処理',
  PROVIDER: 'プロバイダー', MCP: 'MCP', OTHER_API: 'その他のAPI',
}

function format(report) {
  if (report.error) return errors[report.error]
  const lines = ['Pi 1.0.0 / DSH 0.3.0-rc.1 ｜ 静的診断（実行・変換・互換判定なし）']
  for (const [i, r] of report.rows.entries()) {
    const label = ['#' + (i + 1), r.line + ':' + r.column]
    if (r.kind === 'TOOL') {
      label.push('ツール T' + r.id)
      if (r.previousRow) label.push('前の候補 #' + r.previousRow)
      for (const note of r.notes) label.push(messages[note])
    } else if (r.kind === 'EVENT') {
      label.push(messages[r.event], '同種の候補 ' + r.order)
      if (r.unsubscribeBound) label.push('解除用の戻り値を保存。実際の解除は不明')
    } else {
      label.push('対象外：' + messages[r.kind])
    }
    lines.push(label.join('  '))
  }
  if (!report.rows.some(r => r.kind === 'EVENT' || r.kind === 'TOOL')) lines.push('イベント・ツールの直接登録を特定できませんでした。')
  if (report.rows.some(r => r.kind === 'TOOL')) {
    lines.push('T番号はこの入力内だけの匿名ID。DSH の出力スキーマ・描画関数は別途必要です。')
  }
  lines.push('行:列は宣言の位置。実行順・ハンドラーの中身・他の拡張との競合は不明です。')
  return lines.join('\n')
}

async function readOne(input, lang) {
  let size = 0
  const parts = []
  for await (const chunk of input) {
    size += chunk.byteLength
    if (size > MAX_BYTES) return { error: 'SIZE' }
    parts.push(chunk)
  }
  return inspect(Buffer.concat(parts, size), lang)
}

export async function run(args, input) {
  const [flag, lang, mode, ...rest] = args
  let report
  if (flag !== '--stdin' || !['js', 'ts'].includes(lang) ||
      (mode !== undefined && mode !== '--json') || rest.length || input.isTTY) {
    report = { error: 'USAGE' }
  } else {
    try { report = await readOne(input, lang) }
    catch { report = { error: 'INPUT' } }
  }
  return {
    output: mode === '--json' ? JSON.stringify(report) : format(report),
    exitCode: report.error ? 2 : 0,
  }
}

if (import.meta.main) {
  const result = await run(process.argv.slice(2), process.stdin)
  console.log(result.output)
  process.exitCode = result.exitCode
}
