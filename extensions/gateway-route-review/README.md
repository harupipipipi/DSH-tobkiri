# 上流ルートの希望と応答の根拠（#19）

OpenRouter と Vercel AI Gateway の **Chat Completions 専用登録**を持つ DSH プラグインのための部品です。既存プロバイダーを差し替えません。ファイルを置くだけで標準設定画面に項目が増えるものではありません。

## 使い方

1. 対応モデルを通常のモデル選択で開き、会話で `/upstream` を実行します。送信先ゲートウェイ、モデル、登録済み上流の番号、現在の希望を確認します。
2. 例えば `/upstream order 1,2` で候補を 1 と 2 に限定し、この順での優先を希望します。`/upstream only 2` は 2 だけに限定します。対象は重複なしで最大 8 件です。
3. 表示された内容を確認し、2 分以内に `/upstream apply <表示されたID>` を実行します。やめるときは `/upstream cancel` です。以上の操作はモデルに送信しません。
4. 通常どおりメッセージを送ります。その後 `/upstream` を開くと、現在の希望、直近の指定付き要求、その応答で確認できた上流を別々に読めます。確認できなければ「不明」です。指定候補と異なる登録名が返ったら明示します。追加の照会・再送はありません。
5. `/upstream auto` をプレビューし、表示された ID で確定すると解除されます。

希望は今の起動中、同じ会話・同じ登録先・同じモデルの通常要求だけに適用します。別モデルの設定は独立し、元に戻すとそのモデルの希望が再び有効です。補助用途の要求は対象外です。登録情報の世代が変わった場合、古い希望を別の送信先に適用せず失効扱いにします。再登録後に確認し直してください。

## 何を送って何を確認できるか

- [OpenRouter](https://openrouter.ai/docs/guides/routing/provider-selection)：`provider.only` と `allow_fallbacks: false`。順序指定時は同じ候補の `order` も渡します。`/upstream sort price 1,2` は `price` / `throughput` / `latency` による希望であり、実測値や保証ではありません。順序を指定しない場合、フォールバック禁止により最上位の 1 件しか試されないことがあります。ベース名は派生エンドポイントにも合致し得ます。確認は[応答の provider](https://learn.openrouter.ai/courses/first-request/read-the-response)のみです。
- [Vercel](https://vercel.com/docs/ai-gateway/models-and-providers/provider-filtering-and-ordering)：`providerOptions.gateway.only`、順序指定時は同じ集合の `order`。固定版 pi-ai 1.10.0 がこの形式で扱えない `sort` は説明して拒否します。成功イベントに `providerMetadata.gateway.routing.finalProvider` が明示された場合だけ確認します。このメタデータは AI SDK 向けの仕様であり、[OpenAI 互換のストリーム](https://vercel.com/docs/ai-gateway/sdks-and-apis/openai-chat-completions)に必ず載るとは限りません。`resolvedProvider`、試行履歴、モデル名からは推定しません。
- 実際の応答を表す値は登録された公開表示名との完全一致のみ採用します。未登録、矛盾、失敗・中止、根拠なしは「不明」。確認できるのは事業者名までで、個別の設備・地域・経路順を保証しません。
- 追加の履歴ファイルや設定保存はありません。希望と最新の結果をメモリに保持し、コマンドの表示結果は通常の DSH 会話記録に残り得ます。拡張は会話本文、認証情報、ヘッダー、応答本文、ID や生のルーティング情報を収集しません。

## 組み込み方

対象は DSH 0.3.0-rc.1 と pi-ai 1.10.0。[標準モデル設定](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm-pi-ai/src/catalog.ts#L283-L311)の除外設定を変更せず、信頼するプロバイダープラグインが、新規登録時に [PiAiAdapterOptions](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm-pi-ai/src/adapter.ts#L94-L141) を使って 1 回だけ呼びます。プラグインは `commands` と `llm` を inject してください。

```js
import { registerGatewayReview } from 'dsh-tobkiri-gateway-route-review'

// providerAdapterOptions は提供側の登録情報。例の識別子はすべて架空です。
registerGatewayReview(ctx, providerAdapterOptions, [{
  provider: 'example-dedicated',
  gateway: 'openrouter',
  model: 'example/demo',
  upstreams: [
    { slug: 'first', reported: 'First' },
    { slug: 'second', reported: 'Second' },
  ],
}])
```

- `provider` は DSH の未使用のルート ID、`gateway` は `openrouter` または `vercel-ai-gateway`。実際にそのモデルを扱う候補と正式な応答名を登録側が確認して指定してください。コマンドから URL、任意の上流名、モデル、認証情報を渡すことはできません。自動検出は行いません。
- `openai-completions` の正規 `streamSimple`、同じ登録世代のモデル、固定 HTTPS 宛先（`https://openrouter.ai/api/v1` または `https://ai-gateway.vercel.sh/v1`）、`normal` / `maxRetries: 0` が必要です。既存のルーティング上書き・自動切替ルートには対応しません。標準の Anthropic 形式の Vercel ルートは対象外です。
- 指定付き要求では標準の PiAiAdapter を経由し、SDK の生成する要求と希望が一致したときだけ送信します。リダイレクト、アダプターでの再試行、他ゲートウェイへの切替は行いません。別モデルへのフェイルオーバー設定ではありません。

## 回帰試験

上記版のホスト側 peer 依存が同じモジュール解決先に存在する状態で、このディレクトリから実行します。テスト用の登録 `test/host.mjs` は使い捨ての合成環境専用です。通常プロファイルに導入しないでください。

```sh
npm ci --ignore-scripts --legacy-peer-deps --no-audit --no-fund
npm test
npm run test:web -- /path/to/dsh/lib/bin.js /path/to/chromium
npm run test:web -- /path/to/dsh/lib/bin.js /path/to/chromium vercel
```

テストは合成の会話・登録情報・応答だけを使います。Web 試験は使い捨ての DSH プロファイルで通常送信を行い、SDK が生成した要求をプロセス内で受けます。ブラウザーは同一オリジンに限定し、ホストの非ローカル通信は拒否します。実際のゲートウェイ、課金、認証、標準の設定画面への統合、Tauri は未検証です。
