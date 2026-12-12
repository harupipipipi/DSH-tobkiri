# /askonce：1件だけに思考予算を指定する

対応する送信先を明示的に登録した **DSH Web 0.3.0-rc.1** の入力欄で使うコマンドです。通常の会話から履歴を引き継がず、新しく指定した1行だけを送ります。**標準の送信ボタンや既存のプロバイダーに数値指定を追加するものではありません。**

## 使い方

1. モデルを選び、入力欄の `/askonce` 候補を選択して実行します。対応する場合だけ、そのモデルの予算範囲と刻みが出ます。非対応の場合は通常送信を使ってください。
2. 例：`/askonce 1.5k -- この文章を要約してください`。この段階では送信しません。結果の行を開き、プロバイダー・モデル・送信先のオリジン、思考設定、範囲、確定値、送る文面を確認します。
3. 送信する場合だけ、2分以内に**同じ会話**で表示された `/askonce send 確認番号` を実行します。標準のコマンド結果に送信値と回答が残ります。`/askonce cancel` で破棄できます。

`k` は10進数です。`1.5k` は1500、`32k` は32000。最大3桁の小数部は `k` 付きのみで、`K`、`Ki`、`1e3`、区切り記号などを拒否します。`0` は思考オフの代用になりません。送信後も既存の思考設定や他の送信の既定値は変わりません。

- プレビュー本文と回答は DSH の会話のコマンド記録に残ります。秘密を含めないでください。添付・過去の会話・ツールは送信しません。
- 新しいプレビュー、送信先・設定の変更、期限切れ、再起動などで以前の確認番号は使えなくなります。送信開始後の取消・応答失敗は、利用料が発生しなかったことを意味しません。自動再送しません。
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
- `receiverContract` は受け手が認めた正確な `{ provider, model, field: 'thinking_token_budget', min, max, step }`。正の整数、最小値を基準とする刻みです。例示値を実際のサービスの上限と見なさないでください。対応を確認できない場合は登録しません。
- この版は1ルート・1モデル、固定の HTTPS 宛先、`@earendil-works/pi-ai` 1.10.0 の `openai-completions` の `streamSimple` そのもの、モデルの `compat.thinkingTokenBudgetField` が `thinking_token_budget`、選択中の思考レベルが `minimal` / `low` / `medium` / `high` のいずれかに限定します。登録時と同じプロファイル・モデルのオブジェクトが必要です。別の世代に切り替えたら契約を確認して再登録してください。既存の一般向け設定画面のルートは対象外です。
- [DSH の1回限りの prepareCall](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm/src/index.ts#L945-L1009) に専用の呼出しだけを対応付けます。プロファイルを変更せず、呼出し専用の `thinkingBudgets` を使います。SDK の最終ペイロードで指定値・宛先・ユーザー文が一致しない場合、出力枠での自動切り詰めも含め送信を拒否します。リダイレクトと同一確認の再利用も認めません。

## オフライン検証

Node.js 24 と、指定版の DSH / pi-ai を共通の `node_modules` に備えた開発環境を使用します。`package.json` の peerDependencies は Host が供給します。以下は、その依存が親ディレクトリから解決できるワークスペースで、テスト用 `playwright-core` を準備してから実行する例です。別途、公式 CLI と Chromium が必要です。

```sh
cd extensions/one-shot-thinking
npm ci --legacy-peer-deps --ignore-scripts
npm test
npm run test:web -- /path/to/node_modules/@deepseek-ai/dsh/lib/bin.js /path/to/chromium
```

試験専用の `test/receiver.mjs` に合成ルートの構成例があります。公式の LlmRuntime、PiAiAdapter、pi-ai シリアライザーを使い、HTTP 送信をメモリ内の応答に差し替えます。Web 試験では使い捨てプロファイルと合成履歴で実際の入力欄から送信し、再読込後の記録を確認します。本物の資格情報、プロバイダー、課金、Tauri は検証対象外です。
