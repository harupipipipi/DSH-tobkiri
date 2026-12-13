# 生成 API の事前確認（ローカル Web 専用 / Draft）

会話モデルと別に、媒体とサービスを手動で選び、変換後のリクエスト形式や異常時の扱いを
**外部送信ゼロ** で確認するプラグインです。画像・動画・音楽そのものを生成する機能ではありません。
選択肢は固定の試験契約で、アカウントから取得したモデル一覧ではありません。

## 使い方

DSH 0.3.0-rc.1 と Node.js 24 で確認しています。以下はこのディレクトリから、
既存の設定を使わず、新しい試験用のホームで起動する例です。

```sh
npm pack --offline --ignore-scripts --no-update-notifier --no-audit --no-fund
export DSH_HOME="$(mktemp -d)"
dsh plugin --profile web add --offline --ignore-scripts "file:$PWD/dsh-tobkiri-media-preflight-0.1.0.tgz"
dsh --profile web --host 127.0.0.1 --port 0 --no-open
```

1. ブラウザーでローカル DSH Web を開き、サイドバー下の「生成 API の事前確認」を押します。
2. 媒体、モデル、シードまたは秒数を選び、試験用の短い説明を入力します。鍵や個人情報は入力しないでください。
3. 「リクエスト形式を確認」で、固定の宛先、必要な認証方式、本文の項目を確認します。
   説明は実際に変換されますが、確認欄ではバイト数だけを表示します。
4. 「ローカルで試す」で合成応答を検査します。受理と実行中はまだ結果ではありません。
   形式・固定バイト列とブラウザーでのデコードを確認した場合だけ「試験完了」と表示します。
   「消去」または「閉じて破棄」で終了します。

「合成応答」を変更すると、認証失敗・利用上限・提供終了・受理後の結果不明・形式不一致も試せます。
これらは実際のアカウントやサービスの状態ではありません。説明文を変えても見本は変わりませんが、
音楽の試験音は選択した秒数に合わせます。

確認は一回限りです。60 秒で期限が切れると「ローカルで試す」は無効になります。
タブが非表示などでタイマー表示が遅れても、試験開始時に改めて期限を確認します。
媒体を未選択に戻すと、前のモデルやパラメーターの案内も消えます。
設定の変更、取消、結果不明からの自動再試行や他モデルへの切替はありません。

## 試験する入出力

以下は公開仕様の一部を固定したものです。**数値はこの試験用の制限**であり、
実サービスの利用枠・可用性・所要時間・料金を保証しません。説明は UTF-8 320 バイトまで、見本は 600 KiB までです。

|媒体と一次資料|入力の変換|ローカル合成応答|
|---|---|---|
|画像 [fal FLUX Schnell](https://fal.ai/models/fal-ai/flux/schnell/api)|JSON、シード 1〜65535、512×512、PNG 1 枚、4 ステップ|images のデータ URI、未検出フラグとシードを照合|
|動画 [fal LTX Video](https://fal.ai/models/fal-ai/ltx-video/api)|JSON、シード 1〜65535、30 ステップ|video のファイル参照とシードを照合。唯一の .invalid 試験参照を同梱 WebM に対応づける|
|音楽 [fal Stable Audio](https://fal.ai/models/fal-ai/stable-audio/api)|JSON、seconds_total 1〜3、100 ステップ|audio_file に含む WAV のデータ URI|
|音楽 [Stability AI Stable Audio 2.5](https://docs.stability.ai/api-reference/stable-audio-2/text-to-audio)|multipart/form-data、duration 1〜3、8 ステップ、WAV|バイナリと完了理由・シードを想定した合成メタデータ|

[fal の直接呼出し](https://fal.ai/docs/api-reference/inference-api/sync/run)と
[パス付きの呼出し](https://fal.ai/docs/api-reference/inference-api/sync/run-path)は Key、
[Stability AI](https://docs.stability.ai/api-reference) は Bearer 方式として表示します。
どちらも鍵は未設定の印であり、秘密を読み取ったり実際に認証したりしません。
PNG は二色の図形、WebM は 96×54・1 秒の二色の VP8、WAV は長さに応じた 44.1 kHz ステレオの試験音です。
API からこれらのコーデックや形式が必ず返るという主張ではありません。

## 実装範囲と制約

- 公式の [sidebar.footer.action](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-sidebar/src/client/contract/slots.ts#L84-L89) に独立したボタンを追加します。
  [会話 messages](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm/src/types.ts#L564-L576)
  や [会話プロトコル](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm-pi-ai/src/provider.ts#L48-L53)
  の設定には登録しません。ツール、添付、設定保存、独自の Host RPC もありません。
- 入力処理は手動で開いた sandbox iframe 内に限定し、外部接続、親画面とのメッセージ交換、
  出力 URL の取得、履歴への挿入、自動再生を行いません。試験用 Blob URL は編集・破棄で解放します。
- 実運用には、Host 側で本人の選択と資格情報・宛先・モデル版・予算・期限を結び付け、
  結果の由来と取消を確認する契約が必要です。この Draft に実通信、実料金の判定、外部ジョブの照合や
  取消、実サービスの生成物の取得、Replicate の予測処理は含みません。実アカウントでの接続は未検証です。

## テスト

```sh
node --test test/*.test.mjs
# 任意: DSH_RUNTIME は @deepseek-ai/dsh@0.3.0-rc.1 を導入済みの隔離 npm prefix。
# Playwright を require 可能にし、必要なら CHROMIUM に Chromium 実行ファイルを設定。
DSH_RUNTIME=/absolute/path/to/test-prefix node test/web.mjs
```

単体テストのフォーム確認は、同梱の画面と固定サンプル、合成した入力欄・時計を使用します。
実際のブラウザーでのデコードやサービスの利用可否を判定するものではありません。

Web テストは一時ホームで配布物をオフライン導入し、実際の DSH Web で 4 契約を選んで検証します。
Host の外向き通信を拒否し、操作中のブラウザー HTTP・WS 送信、外部アクセス、入力のログ出力、
ダウンロードやページエラーがあれば失敗します。試験終了時に一時ホームを破棄します。
