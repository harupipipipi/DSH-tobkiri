# Replicate の非同期予測受付（Host 組み込み用・Draft）

指定した公開モデルの版へ、会話本文ではなく入力した1行だけを渡します。DSH の人向けコマンドに登録する部品です。**単体では登録も接続もせず、認証や実通信は提供しません。** 会話モデル、Agent ツール、通常の送信設定には触れません。

## 使い方

対応する Host が明示的に組み込んだときだけ、待機中の会話で次の手順を使えます。ここでの入力と登録名は架空の例です。

1. `/rpred` でアカウントの別名、登録済みの候補、入力欄、結果形式、制限を確認します。deployment は登録時の情報だけ表示します。
2. `/rpred plan tiny 例文` で公開版を指定します。送信はまだありません。入力は `text` または `prompt` の1項目だけ、改行なしで最大1,024 UTF-8 バイトです。ファイルや URL の送信には使いません。
3. 表示されたアカウント、モデルの64桁の版、バイト数、期限を確認し、120秒以内に `/rpred submit <受付番号>` を実行します。確認欄には原文を再掲しません。見直しは `/rpred discard` で破棄して入力し直します。プランは会話ごとに1つだけです。
4. `/rpred show` はローカルの受付を未決優先・要求時刻の新しい順で3件まで表示します。同時刻なら保存表の後ろにある受付を優先します。`/rpred show <受付番号>` は1件を指定します。番号はローカルの操作を識別する値で、外部の予測 ID とは別です。
5. `/rpred refresh <受付番号>` は既存 ID を1回だけ照合します。`/rpred cancel <受付番号>` は同じ ID の取消を1回だけ要求します。どちらもユーザーの明示操作です。受付時に得た URL、リダイレクト先、入力された外部 ID は使いません。

`starting` は受付・起動待ち、`processing` は実行中です。`succeeded` に加えて ID・モデル・版・出力型も確認できたときだけ成果物を表示します。出力は `application/json` の数値1個（`score`）または1〜16個の配列（`scores`、全要素0〜1）です。実行中に出力があっても使いません。出力削除・型違いは「サービス完了・成果物なし」、`failed` は予測失敗、`aborted` は開始前の期限切れです。取消確認は `canceled` だけです。

## 送信と復帰の境界

操作中にセッションが破棄されたら、同じセッションが再登録されても古い操作の結果を直接表示しません。これは外部の取消ではありません。再送せず、元の会話で `/rpred show` を使い、保存された受付を確認してください。

- 作成1回、照合12回、取消要求1回まで。各待ち時間は10秒、作成時の `Cancel-After` は登録値5〜300秒です。**通信回数と待ち時間の制限であり金額の保証ではありません。** 開始後に取り消しても費用が発生する場合があります。
- 1つの Host プロセスで書き込む専用のプロファイルと永続ストレージが前提です。`storageDomain` の `tobkiri_replicate_receipts` に、要求を渡す前に未確定の受付と使用枠を保存します。保存に失敗したら先に進みません。多重操作は待ち行列にせず拒否します。プランは全体32件、受付は全体256件まで。自動削除や上限の自動リセットはありません。
- 再起動時には送信しません。同じ会話 ID・作成時刻、アカウント、登録内容、現行の許可を再確認します。通信の中断、ローカルの期限超過や取消要求だけでは外部の終状態は分かりません。信頼できる既存 ID があれば本人が照合できます。作成応答の喪失、版の相違などで ID を確定できなければ、登録先での確認が必要です。未決の間はその会話から追加作成できません。ID の推測、再送、一覧取得による紐付け、強制解除はありません。
- `recordInput: false` でコマンドの原文を DSH の `command/run` に残しません。受付・結果にはルート名、版、会話と予測の識別子、時刻、使用回数、検証済み数値などを保存します。コマンド結果もセッションに記録されます。入力、プロバイダーの生ログ、URL、エラー本文、応答の余分な項目は受付にもコマンド出力にも記録しません。クライアント側の入力履歴や下書き保存、他のプラグインは対象外です。秘密を入力しないでください。

## Host の接続契約

信頼済みの Host プラグインで `commands`、`sessions`、`storageDomain` を inject し、`await registerPredictionReceipts(ctx, config, { authorize, exchange })` を1回だけ呼びます。例は `test/receipts.test.mjs` の合成 Host を参照してください。

- `config.account` は秘密でない安定したアカウント別名（`acct-` から始まる識別子）。`config.routes` は明示した1〜8件の許可リストです。各要素は `kind: "public"`、一意の `alias`、`model: "owner/name"`、小文字16進64桁の `version`、`field`、`output`、`seconds` です。Host がアカウントの本人性と対象版の入力・出力 schema を検証する必要があります。`kind: "deployment"` では `deployment: "owner/name"` と `release` も必要です。作成 API に版を固定する条件がないため、**deployment への送信も公開版への代替送信も行いません**。
- `authorize({ session, created, account, route, action })` は同期・通信なしで現行の権限と期限を確認し、許可時のみ `true` を返します。操作は `list`、`plan`、`show`、`submit`、`refresh`、`cancel` です。登録内容の変更は組み直し、古い別名を別アカウントに再利用しないでください。
- `exchange(wire, signal)` は信頼済みのアカウント専用境界です。`wire` は固定 URL、method、作成時の headers と JSON body、制約、照合用のローカル番号とアカウント別名を含みます。Host 側で同じアカウントと許可を保証し、ローカル情報は外部へ出さず、リダイレクト・自動再試行禁止、応答上限65,536バイト、AbortSignal を守る必要があります。戻り値は `{ status: HTTPステータス, body: 解析済みJSON }`。この部品は秘密を扱わず、任意の通信実装がこれらを守ることまでは保証できません。
- 応答 ID は英小文字・数字26文字に限定し、既出 ID や別の版を拒否します。全モデルや全 ID 形式には対応しません。外部メディアや自由文の取得、標準認証との結合、標準 UI、複数プロセス間排他は未対応です。

## 検証

Node.js 24 で `npm ci --ignore-scripts` の後に `npm test`。テストは一時ディレクトリの DSH 0.3.0-rc.1 CommandRuntime、SessionStore、StorageDomain、JSON バックエンドと、通信しない合成の認可・応答を使います。実プロバイダーやモデル版の提供状況は検証しません。

仕様：[Replicate HTTP API](https://replicate.com/docs/reference/http)・[非同期作成と期限](https://replicate.com/docs/topics/predictions/create-a-prediction)・[状態遷移](https://replicate.com/docs/topics/predictions/lifecycle)・[DSH のコマンド](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/interaction/commands)・[DSH の保存契約](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/storage/storage-domain)。
