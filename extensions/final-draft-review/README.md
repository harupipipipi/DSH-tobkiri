# 公開・納品前の原稿レビュー（Draft）

DSH Web の「設定」に追加する任意の拡張です。原稿と対象を自分で入力し、既定とは異なるモデルの指摘を読んでから、修正するかどうかを自分で判断します。**原稿の公開・納品、Git 操作、操作承認は行いません。** [#110](https://github.com/harupipipipi/DSH-tobkiri/issues/110) のうち、独立した再確認と対象版の照合だけを扱います。

## 試す

Node.js 22.19 以降、npm、DSH CLI と pnpm を用意してください。リポジトリのルートから次を実行します。上の 4 行だけならアプリを起動せずに模擬レビューを試験できます。初回の依存パッケージ取得には通信が必要です。

```sh
cd extensions/final-draft-review
npm ci --ignore-scripts
npm run build
npm test

# 以下は新規の検証用プロファイルに追加する macOS / Linux の例
export DSH_HOME="$(mktemp -d)"
dsh plugin --profile web add "link:$PWD"
dsh web
```

解除は Web の停止後に同じ環境で `dsh plugin --profile web remove tobkiri-final-draft-review`。リンク先は解除するまで移動しないでください。デスクトップに自動では組み込まれません。

1. **設定 → 原稿レビュー → このプロファイルの設定を開く**。初期値は OFF です。対象を納品・公開・両方から選び、レビュー担当モデルとモードを保存します。既定モデルと同じ ID は選んでも送信できません。
2. 対象・宛先の呼称と本文を入力し、「送信内容を確認」を押します。ここで Host に渡すのは操作種別、設定の識別値と指示・資料の SHA-256 で、本文や宛先はまだ渡しません。
3. **実際にモデルを使う場合のみ**、送信先・モデル・指示と資料の全文を確認し、チェックボックスをオンにして「1回だけレビューを依頼」を押します。この段階で資料が DSH Host から外部の DeepSeek API に送られ、利用料が発生することがあります。個人情報や秘密は入力しないでください。取り消しても送信済みの内容や課金は取り消せません。
4. 指摘と残るリスクを読みます。「警告」は指摘のある版も読了にできます。「ブロック」は修正提案や判定不能のある版を、この画面で確認済みにできません。モデル障害、形式不正、対象版の失効時は判定を破棄します。原稿に戻ると再度の依頼が必要です。

### 接続の前提

公式 DSH 0.3.0-rc.1 の信頼できる Web プロファイルを想定しています。既定モデルの設定と、API キー方式の `deepseek-official` が必要です。この拡張にキーを入力する欄はありません。DSH の `llm-deepseek.baseURL` が明示的に `https://api.deepseek.com/anthropic`（末尾 `/v1` も可）であり、同設定のモデル一覧に選択した `deepseek-flash` または `deepseek-v4-pro` がある場合に限ります。接続先の省略、環境変数での指定、独自プロキシ、アカウント方式には対応しません。既存の提供先をこの拡張のために変更しないでください。

入力前にアカウント、ファイル、会話、ワークスペースを読み取ることはありません。拡張が参照するのはマスク済みのプロファイル設定と登録経路です。送信時の認証や通常のリクエスト付加情報は DSH 標準のアダプタが担当します。モデル一覧の更新が必要なら同アダプタが処理します。

## 照合と範囲

- Host は [Connection の owner 専用ルート](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/connection/src/rpc-host.ts#L151-L158) で、操作・宛先・本文・固定指示・モデル・設定版を照合します。期限はプレビューから 120 秒、依頼は一度に 1 件だけです。本文は 8,192、宛先の呼称は 96 UTF-16 単位まで。確認用の識別子は使い切りで、Host 再起動後には通用しません。保存するのはモード・対象種別・モデルだけです。
- モデルへの入力は固定の指示と、未検証の資料として扱う JSON だけです。[準備済みの単発呼び出し](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm/src/index.ts#L943-L1012) を使い、ツールの宣言や実行、子 Agent、既存セッション、独自の自動再試行は使いません。指摘は文字として表示し、自動適用しません。入力中の指示によってモデルの判断が誤る可能性は残ります。
- 比較対象はプロファイルの**既定モデル ID**です。原稿の実際の作者、会話ごとのモデル変更、モデルの別名や独立した Agent Profile の本人性は判定しません。確認は画面上の読了だけで、他の所有者権限のクライアントに対する人間の操作証明ではありません。
- [公式ツールの認可・ガード](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/tools/README.md#L89-L97) は変更しません。Git の実行側から取得した HEAD・tree・差分・リモート、公開サービスの実際の送信先、実行権限とは結び付いていません。外部効果の直前に版を再検証して実行を止める機能や、承認に使える証明はありません。

## ブラウザーテスト

ビルド後、信頼できる [公式 DSH ソース](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87) と Chromium の場所を指定します。

```sh
DSH_SOURCE=/path/to/deepseek-harness CHROMIUM=/path/to/chromium npm run test:ui
```

`npm test` は公開版の App Boot・Settings・Connection・LlmRuntime と一時プロファイルを使い、提供先・モデル・応答はテスト用です。ブラウザーテストは公式モジュールローダー・スロットに拡張を読み込み、ブラウザーの送信をプロセス内の同じ構成へ転送します。アクセス権と設定更新の Remote はテスト用の橋渡しです。外部モデル・実アカウント・実機 WebView には接続しません。
