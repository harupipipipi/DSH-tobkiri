# /askonce：1件だけに思考予算を指定する

対応する送信先を明示的に登録した **DSH Web 0.3.0-rc.1** の入力欄で使うコマンドです。通常の会話から履歴を引き継がず、新しく指定した1行だけを送ります。**標準の送信ボタンや既存のプロバイダーに数値指定を追加するものではありません。**

## 使い方

1. モデルを選び、入力欄の `/askonce` 候補を選択して実行します。対応する場合だけ、そのモデルの予算範囲と刻みが出ます。非対応の場合は通常送信を使ってください。
2. 例：`/askonce 1.5k -- この文章を要約してください`。この段階では送信しません。結果の行を開き、プロバイダー・モデル・送信先のオリジン、思考設定、範囲、確定値、送る文面を確認します。モデル側の設定名が異なる場合は `medium（送出：high）` のように表示します。`送出：数値のみ` は数値予算だけを指定し、設定名は送らない意味です。
3. 送信する場合だけ、2分以内に**同じ会話**で表示された `/askonce send 確認番号` を実行します。標準のコマンド結果に送信値と回答が残ります。`/askonce cancel` で破棄できます。

`k` は10進数です。`1.5k` は1500、`32k` は32000。最大3桁の小数部は `k` 付きのみで、`K`、`Ki`、`1e3`、区切り記号などを拒否します。`0` は思考オフの代用になりません。送信後も既存の思考設定や他の送信の既定値は変わりません。

**指定できる上限は文面によって変わります。** SDK が見積もった思考と回答の合計出力枠から回答用の1024を引き、送信先の上限・刻みに収まる範囲を表示します。たとえば出力枠3000、最小500、500刻みなら思考予算は500・1000・1500です。2000を入力しても1500へ勝手に丸めず、送信前に拒否します。これはリクエストの上限で、回答の長さを保証するものではありません。

- プレビュー本文と回答は DSH の会話のコマンド記録に残ります。秘密を含めないでください。添付・過去の会話・ツールは送信しません。
- 新しいプレビュー、送信先・出力枠・思考設定の変更、期限切れ、再起動などで以前の確認番号は使えなくなります。処理中は同じ会話からもう1件を確定できません。`cancel` で破棄できるのは未確定のプレビューだけです。送信開始後に応答を確認できない場合は未送信とは扱わず、自動再送もしません。
- 記録は送信時の**指定値**です。サーバーが実際に使ったトークン数や請求額を意味しません。

## プロバイダー所有者向けの組み込み

このパッケージだけで既存の送信先を有効化しません。新規の専用ルートを管理する信頼済み Host プラグインが、`commands` と `llm` を注入される場所で、通常のアダプター登録に代えて1回呼び出します。既存ルートの上書き・キーの移行・URLの入力は不要です。

```js
import { registerOneShot } from 'dsh-tobkiri-one-shot-thinking'

export const inject = ['llm', 'commands']
export function apply(ctx) {
  // 下記2つは、送信先の所有者が管理・検証した情報です。
  registerOneShot(ctx, providerAdapterOptions, receiverContract)
}
```

- `providerAdapterOptions` は公式の [PiAiAdapterOptions](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm-pi-ai/src/adapter.ts#L94-L141)。認証は従来どおりアダプターが担当します。利用者の入力から接続先、認証情報、任意のフィールドを指定できません。
- `receiverContract` は受け手が認めた正確な `{ provider, model, field: 'thinking_token_budget', min, max, step }`。正の整数、最小値を基準とする刻みです。任意で利用者に表示できる契約版 `revision: 'v1'` を指定できます。例示値を実サービスの上限と見なさず、対応を確認できない場合は登録しません。外部で同名モデルだけが差し替わった場合を自動検出する機能はありません。
- この版は1ルート・1モデル、固定の HTTPS 宛先、`@earendil-works/pi-ai` 1.10.0 の `openai-completions` の `streamSimple` そのもの、モデルの `compat.thinkingTokenBudgetField` が `thinking_token_budget` に限定します。思考レベルと送出名は `minimal` / `low` / `medium` / `high` に対応します。設定名を送らないモデルは `compat.supportsReasoningEffort: false` が必要です。別形式の思考欄・中継先指定・サンプリング欄からの予算や出力枠の上書きには対応しません。
- [公式アダプターの世代判定](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm-pi-ai/src/adapter.ts#L338-L352)に合わせて、`profiles()` の Map・プロファイル・piProvider・モデルは同一世代では同じオブジェクトを返してください。契約や世代の変更時には旧登録を解除し、再確認してから新規登録してください。
- [DSH の1回限りの prepareCall](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm/src/index.ts#L945-L1009) に専用の呼出しだけを対応付けます。プロファイルを変更せず、呼出し専用の `thinkingBudgets` を使います。SDK のペイロードと送信直前の JSON 本文の両方で、予算・出力枠・設定名・モデル・ユーザー文を照合します。リダイレクトと同一確認の再利用も認めません。

## オフライン検証

Node.js 24 と、指定版の DSH / pi-ai を共通の `node_modules` に備えた開発環境を使用します。`package.json` の peerDependencies は Host が供給します。以下は、その依存が親ディレクトリから解決できるワークスペースで、テスト用 `playwright-core` を準備してから実行する例です。別途、公式 CLI と Chromium が必要です。

```sh
cd extensions/one-shot-thinking
npm ci --legacy-peer-deps --ignore-scripts
npm test
npm run test:web -- /path/to/node_modules/@deepseek-ai/dsh/lib/bin.js /path/to/chromium
```

試験専用の `test/receiver.mjs` に合成ルートの構成例があります。公式の LlmRuntime、PiAiAdapter、pi-ai シリアライザーを使い、HTTP 送信をメモリ内の応答に差し替えます。Web 試験では使い捨てプロファイルと合成履歴で実際の入力欄から送信し、再読込後の記録を確認します。本物の資格情報、プロバイダー、課金、Tauri は検証対象外です。
