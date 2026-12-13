# 固定 Worker の試算ツール（オフライン版）

[移行要件 #114](https://github.com/harupipipipi/DSH-tobkiri/issues/114) の **Draft**。
公式 DSH の Native ツール登録と1回ごとの承認を使って、与えられた入出力トークン数と仮単価から見積額を計算します。
接続先は **同一プロセスの合成 Worker `memory:token-quote`、契約 v1** に固定しています。
**Cloudflare への接続やデプロイは未実装・未検証**です。ネットワーク、料金取得、認証情報、外部モデルは不要です。

## 試す

Node.js 24.24.0 と、信頼できる隔離済み npm prefix にある `@deepseek-ai/dsh@0.3.0-rc.1` 一式を使います。
このディレクトリから実行します。グローバルのプロファイルや既存の会話は使いません。

```sh
export DSH_RUNTIME=/path/to/local/npm-prefix
node --permission --allow-fs-read="$PWD" --allow-fs-read="$DSH_RUNTIME" \
  --import ./test/deny-network.mjs example/quote.mjs 1000 200 3000 12000
```

引数は順に、入力トークン数・出力トークン数・入力単価・出力単価です。
単価の単位は**百万トークンあたり千分の1ドル**です。例では仮の入力単価3ドル、出力単価12ドルを使います。
確認文を読んで、この1回に限り実行する場合だけ対話端末で `YES` を入力します。上の例は **5,400 micro-USD（0.005400ドル）** です。
見積額は入出力の合計を百万分の1ドル単位で切り上げます。非対話・拒否・時間切れは実行許可になりません。
実際の請求や費用上限の保証ではありません。

## 公式機能との差と接続点

- 公式の [MCP Client](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/mcp/mcp-client/README.md#use-this-package) は既存の外部 MCP サーバーへ接続し、
  [サーバーの名前・スキーマでツールを登録](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/mcp/mcp-client/src/tools.ts#L235-L285) します。
  [Exec Host](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/exec-host/README.md#use-this-package) は実行先で関数を動かす別の枠組みです。
  ここでは動的なツール一覧やプログラム、接続先文字列を受け取らず、あらかじめ合意した一種類の数値だけを渡します。
- [例の構成](./example/runtime.mjs) は公式 Cordis・SessionStore・NativeToolRegistry・ApprovalService を読み込みます。
  Agent の所有者オブジェクトと SessionData の保存先、Worker を合成し、実行中の1ターンだけをメモリー上に用意します。
  [アダプター](./src/adapter.mjs) の `attach` は既定無効です。明示選択した対象・版・許可リストが一致して初めて、
  指定した Agent のスコープで `tobkiri_worker_quote_v1` を [defineTool](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/tools/src/schema.ts#L559-L602) により登録します。
  公式の [引数ルートは開いたオブジェクト](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/tools/src/schema.ts#L100-L107) なので、余分な項目をさらに拒否します。
- 承認には [approval.request](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/interaction/user-approval/src/index.ts#L225-L263) を使います。
  `allowed-once` と、同じ Session・所有者・定義、承認の2イベント以外に進んでいない版が必要です。
  他の Agent、プログラムの内側、外部実行先、重複する呼出し ID、同時実行を認めません。
  公式の承認サービス自体は機械応答も許すため、実運用で誰が許可したかの保証は別途必要です。端末デモの応答役は専用の隔離構成だけに置きます。

## 境界と結果

- [固定形式](./src/protocol.mjs) は各トークン数 0〜2,000,000、各単価 0〜1,000,000 の整数4項目だけです。
  往路320バイト、復路192バイト以内の正規形を照合します。[Worker](./src/worker.mjs) は加算・乗算・切り上げだけを行い、最大の積和は4兆です。
  要求 ID・版・接続先・ツール・金額の丸め範囲まで一致した結果だけを返します。
- 1回の登録につき承認機会は最大8回、Worker 受け渡しは最大4回、同時に1件です。承認は30秒以内、処理は1秒以内です。
  協調的な中止と期限後の結果破棄を行います。未信頼のコードを強制停止するサンドボックスではありません。
- 一回許可の前の拒否・中止と、受け渡し後の応答喪失・時間切れ・中止による**結果不明**を分けます。
  合成の401/403やリダイレクトも拒否し、転送・再試行・ホスト代替をしません。結果不明になった登録は追加の依頼も受けません。
- `audit()` は最新32件の要求 ID・固定ツール・対象・版・判定・受け渡し有無だけです。Worker 応答の本文や例外はそのまま表示しません。
  これはインメモリーの検証記録で、再起動をまたぐ重複防止や永続監査ではありません。
  公式のモデル実行では別途 [Tool 引数が記録され得ます](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/tools/src/batch.ts#L240-L250)。
  この例には秘密情報を入力せず、既存のモデル経路に挿入しないでください。

## 検証

```sh
node --permission --allow-fs-read="$PWD" --allow-fs-read="$DSH_RUNTIME" \
  --import ./test/deny-network.mjs --test --test-isolation=none test/*.test.mjs
```

実行例・試験ともに DSH のインストールやネット接続を行いません。ネットワーク検査はテストで使う Node 通信 API への呼出しを拒否するものです。
ホスト側の資格情報管理、実際の接続先との相互認証・リダイレクト封止、受信途中での上限、実 Worker の CPU や課金制限、運用ログはこの Draft の外です。
通常の DSH プロファイルに追加する新しいコマンドではありません。
