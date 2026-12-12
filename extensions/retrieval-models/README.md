# 検索用モデルのホストサービス

DSH のチャット生成 API を経由せず、文書の埋め込みと検索候補の再ランキングを呼び出す任意の [Cordis バンドル](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/docs/user/develop/basic/publish.md) です。導入だけでは通信しません。チャット候補・ツール・デスクトップ画面・既存の認証情報は変更しません。

## 呼び出し

DSH 0.3.0-rc.1 以降の検証用プロファイルに追加する場合、リポジトリのルートで次を実行します。

```sh
dsh plugin --profile demo add ./extensions/retrieval-models
dsh --profile demo --dump-config
```

ホスト側の利用プラグインで `export const inject = ['tobkiriRetrievalModels']` を宣言します。`ctx.tobkiriRetrievalModels.models` はローカルの対応一覧です。
下記の関数は呼ぶと入力を Cohere に送信し、課金される場合があります。利用者が送信を許可したデータだけを渡し、鍵は信頼したホストから呼び出しごとに渡してください。モデル入力・パッチ・ログに鍵を含めないでください。

```js
async function search(ctx, documents, query, apiKey, signal) {
  const service = ctx.tobkiriRetrievalModels
  const options = { apiKey, signal, timeoutMs: 15000 }
  const { vectors } = await service.run({
    provider: 'cohere', task: 'embed', model: 'embed-v5.0-fast',
    inputType: 'search_document', texts: documents, dimensions: 512,
  }, options)
  const { results } = await service.run({
    provider: 'cohere', task: 'rerank', model: 'rerank-v5.0-fast',
    query, documents, topN: Math.min(5, documents.length),
  }, options)
  return results.map(hit => ({ ...hit, vector: vectors[hit.index] }))
}
```

- [Embed v2](https://docs.cohere.com/reference/embed): テキストのみ。`search_document` と `search_query`、[対応次元](https://docs.cohere.com/docs/models) は 256 / 512 / 768 / 1024 / 1536 / 2048（既定）。入力順の `vectors` が件数・次元と一致し、全要素が有限の数値か検証します。`truncate: NONE` で暗黙の切り詰めを防ぎます。
- [Rerank v2](https://docs.cohere.com/reference/rerank): `topN` は 1～文書数（既定は全件）。`rank` は 1 始まり、`index` は元の文書配列の 0 始まりです。同文でも区別できます。`document` は送信時の原文、`score` は [0～1 の関連度](https://docs.cohere.com/docs/reranking-best-practices) です。件数・範囲・重複・降順を検証し、不正な応答は部分採用しません。
- ローカル上限は両タスクとも 1～96 件、各入力は UTF-8 で 4,096 バイトまで、再ランキングのクエリは 2,048 バイトまでです。これはトークン数の保証ではありません。再ランキングではプロバイダー側の `max_tokens_per_doc` を 4,096 に指定し、超過時は先方で切り詰められます。
- 固定の HTTPS 宛先のみ。リダイレクト・自動再試行はしません。`timeoutMs` は 1～120,000（既定 30,000）、応答本文の取得も対象です。中断は送信済み処理・課金の取り消しを保証しません。
- エラーは `RetrievalError.code` と HTTP 失敗時の `status` で判別します。例: `UNSUPPORTED_TASK`、`UNSUPPORTED_MODEL`、`LIMIT`、`INVALID_RESPONSE`、`AUTH`、`PROVIDER_REJECTED`、`RATE_LIMIT`、`TIMEOUT`、`CANCELLED`、`CLOSED`（プラグイン終了）。プロバイダーの本文や元の通信例外は返しません。

## オフライン検証

このディレクトリで `npm test` を実行します。Node.js 22.19 以降のみで、依存パッケージや鍵は不要です。`@deepseek-ai/cordis` 4.2.0 が解決できる環境では `npm run test:cordis` で実際のサービス登録・注入・呼び出し・終了も確認できます。どちらも通信はテスト用関数に置き換えます。実サービスの契約やモデル利用権を確認するテストではありません。
