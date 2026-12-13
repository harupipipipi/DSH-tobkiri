// Import only the fixed validators, inside the error boundary. Even an
// incomplete installation must not print a path or dependency stack.
let Refusal;

const advice = {
  'invalid-command': '引数は --pick <reviewId> または --cancel のみです。適用操作はありません。',
  'size-limit': '入力は空でない 64 KiB 以下の JSON にしてください。',
  'invalid-json': 'UTF-8・重複なし・JSON.stringify 準拠の入力が必要です。',
  'unsupported-format': '対応する宣言形式・版を確認してください。',
  'two-layers-required': '対象の宣言を適用順に 2 件だけ指定してください。',
  'ambiguous-identity': '公開パッケージの短い識別子を重複なく指定してください。',
  'unsupported-identity': '対応する公開識別子・固定版が必要です。',
  'unsupported-contract': '対象は ui-theme の色選択と文字サイズだけです。',
  'unsupported-overlay': '各宣言に既存表示行の上書き 1 件だけが必要です。',
  'unsupported-later-theme': '後置の合成テーマは profile・home 各1件、overlays 最大8件の config・disabled だけです。',
  'unsupported-value': '公開設定の値が対応範囲外です。',
  'unsupported-peer': '対象外または不足している依存先があります。',
  'unsupported-requirement': '依存版の範囲が対象外です。',
  'invalid-guide': '資料の宣言、対応、形式、サイズ、文字コードを確認してください。',
  'undeclared-guide': '版付きの宣言がない資料は扱えません。',
  'runtime-mismatch': '公式スキーマと実行対象の版が一致しません。',
  'stale-or-unknown-option': '候補が変わったか不明です。最新版で診断し直してください。',
  'unexpected-composition': '上書き対象または静的合成の結果が想定と異なります。',
  'dry-run-failed': '独立案の合成・適合性検証に失敗しました。',
};

async function run(args) {
  if (args.length === 1 && args[0] === '--cancel')
    return { status: 'cancelled', selected: null, approved: false, applied: false };
  const input = await import('./lib/input.mjs');
  Refusal = input.Refusal;
  if (args.length && !(args.length === 2 && args[0] === '--pick' && /^[0-9a-f]{64}$/.test(args[1])))
    throw new Refusal('invalid-command');
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > input.MAX) throw new Refusal('size-limit');
    chunks.push(chunk);
  }
  const { review } = await import('./lib/review.mjs');
  const report = review(Buffer.concat(chunks), args[1]);
  if (report.status === 'blocked') process.exitCode = 2;
  return report;
}

try { console.log(JSON.stringify(await run(process.argv.slice(2)), null, 2)); }
catch (err) {
  const code = Refusal && err instanceof Refusal ? err.message : 'validation-failed';
  console.log(JSON.stringify({ status: 'refused', code, approved: false, applied: false,
    reason: advice[code] ?? '対象外の宣言か、検証できないデータです。' }));
  process.exitCode = 2;
}
