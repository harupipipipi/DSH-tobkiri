# 予定カレンダー

[DSH-tobkiri #60](https://github.com/harupipipipi/DSH-tobkiri/issues/60) 用の任意の Web プラグインです。サイドバーの「予定カレンダー」から月を開き、日付をクリックするか、矢印で移動して Enter で選びます。数字はその日に予定がある有効なタスクの数です。予定名を開くと、現在の指示と予定時刻を確認できます。

## 導入

Node.js 22.19 以上、Schedule を有効にした DSH の web プロファイルを想定。以下はこのディレクトリで実行する例です。最後のコマンドだけがプロファイルを変更します。実際に使っているプロファイル名に合わせてください。

```sh
npm ci --ignore-scripts
npm run build
npm test
dsh plugin --profile web add "file:$PWD"
```

ビルドは `lib/client.js` と第三者ライセンスを生成します。ブラウザの React は DSH が提供します。変更後は再ビルドし、必要に応じてプロファイルを再読込してください。解除するには `dsh plugin --profile web remove tobkiri-schedule-month` を使います。

## 表示と操作

- DSH [標準の予定一覧](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-schedule/src/client/index.ts#L125-L135)と同じ `schedule/catalog` を読みます。変更通知・再接続・詳細を開いた時に再取得し、前の読取結果が最新の予定を上書きしないようにします。編集、停止、履歴の確認は標準の「予定一覧」で行います。
- 表示はブラウザのタイムゾーンです。休止・終了は集計のみ。繰り返しは表示月の各日についてタスクごとに最初の予定を出します。次回は [Host の次回時刻と配信下限の遅い方](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-schedule/src/client/task-record.ts#L5-L13)。以後は予測で、実行履歴や配信保証ではありません。未対応の規則を推定で埋めません。
- Cron・RRULE・毎日／毎週の壁時計の解決には公式 [dsh-util-time](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/util/time/README.md) を使用。毎日／毎週の存在しない時刻は飛ばし、重複時は早い方を採る既存規則です。端末と Host のタイムゾーンデータの差で予測が変わる可能性があります。
- `schedule/create` が許可されている場合だけ、日付から1回の予定を作成できます。存在しない時刻は不可、重複時は UTC オフセットを選択します。指示・固定時刻・宛先を確認し「この内容で作成」を押したときだけ、標準の `at` / `new_once` を送ります。応答不明時は自動再試行しません。新規の権限や履歴取得経路はありません。

## 再現テスト

`npm test` は日付境界、うるう年、夏時間、規則と状態を検証します。UI はビルド後、信頼できる公式 DSH のローカルチェックアウト（検証版 [bb6cdc38](https://github.com/deepseek-ai/deepseek-harness/commit/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87)）と Chromium を明示して実行します。

```sh
DSH_SOURCE=/path/to/deepseek-harness CHROMIUM=/path/to/chromium npm run test:ui
```

公式の `ClientModuleSystem` / `SlotCore`、React、Chromium とビルドしたブラウザエントリを使い、通信を遮断します。Cordis のライフサイクル、権限、一覧と作成先はテスト専用です。実際の予定は作らず、実プロファイルへの導入や Tauri ホストとの接続は検証しません。
