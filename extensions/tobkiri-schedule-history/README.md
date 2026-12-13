# 予定の配信履歴

[DSH-tobkiri #43](https://github.com/harupipipipi/DSH-tobkiri/issues/43) のうち、**配信・ターンへの受理・そのターンの終了理由**を既存記録から見分ける任意の Web 拡張です。履歴を別に保存せず、予定と会話を読み直して照合します。タスクの達成や期限切れを判定するものではありません。

## 使い方

Schedule と Session が入ったローカル DSH Web 向けです。このディレクトリでビルドしてください。最後のコマンドだけが指定プロファイルを変更します。

```sh
npm ci --ignore-scripts
npm test
npm run build
dsh plugin --profile web add "file:$PWD"
```

サイドバーの「予定の配信履歴」→「予定を選ぶ」から予定名を選択します。配信記録を新しい順に表示します。**配信先の会話を照合するのは、その行で「ターンを照合」を押したときだけ**です。時刻はブラウザのタイムゾーンです。結果は照合時点のもので、再照合できます。解除は `dsh plugin --profile web remove tobkiri-schedule-history` です。

| 表示 | 必要な証拠 |
| --- | --- |
| 配信済み | [受信箱への保存レシート](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/schedule/schedule/README.md#L340-L345)。これだけでは実行の証拠になりません。 |
| 受理済み | その予定 ID の配信先会話で、配信メッセージ ID と一致する唯一の [予定起源の入力](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/schedule/schedule/src/runtime.ts#L385-L395) がターン内のステップに追記されたこと。 |
| 照合時に会話が入力待ち | 当該ターンが未終了で、同じ読取位置の有効な会話に承認・質問等の入力待ちがあります。[公式と同じく稼働フラグより入力待ちを優先](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/session-controller/src/state/controller.ts#L191-L195)します。会話単位の情報なので、この指示が承認を求めたとは断定しません。 |
| 照合時に実行中 | 同じ読取位置で当該ターンが未終了で、`session/state` で稼働と入力待ちなしを確認。入力待ち情報が欠ける場合は「受理済み・終了未確認」のままです。 |
| 正常終了・中止・失敗・ブロック・出力上限 | 同じターンの [turn/end の構造化された理由](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/session/src/types.ts#L198-L233)。復旧時の `interrupted`、分岐の `forked`、不明な理由は成功にしません。 |

「会話とターンの記録を開く」で、会話 ID、メッセージ ID、該当ターンとステップ、受理・開始・終了イベントの位置を確認できます。[通常チャットを開くと有効化が要求される](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/session-controller/src/client/transport.ts#L211-L219)ため、ここでは [受動的な履歴読取](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/session-controller/src/index.ts#L350-L359) の詳細だけを表示し、元のチャットへ移動しません。

## 範囲と制約

- 既存の `schedule/list` と `schedule/history` はホスト全体を対象にします。ループバック判定・既存の読取権限・対象会話の一覧掲載とアーカイブ状態を確認します。会話の照合には `session/events` と `session/state` の権限が必要です。[接続世代の消失・交代](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/connection/src/client/index.ts#L61-L67)、権限の失効、対象会話の[所属ワークスペース](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/workspace-controller/src/types.ts#L17-L29)や作業ディレクトリの変化で照合を中止し、表示済みの照合結果も破棄します。復帰後は自動で照合しません。一覧にあるワークスペース未所属の会話は照合できますが、複数の所属があれば照合しません。
- 公式 API の応答には指示、会話本文、キュー等が含まれ得ます。ここでは表示と重複検出に必要な項目だけを抜き出し、本文・エラー詳細は画面に出さず、独自保存や外部転送もしません。予定変更・接続断で一覧も破棄します。
- 予定・履歴は各16件ずつ。照合対象の会話は最初の末尾位置に固定し、1ページ64メッセージの要求を最大4回、計8,192イベントまで検査します。ログの欠落や矛盾、上限超過は判定に使いません。これは処理件数の上限であって応答バイト数の制限ではありません。予定削除後や保存期間外の記録は復元できません。
- [同じ配信を複数の予定が共有する](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/schedule/schedule/src/runtime.ts#L291-L305)場合があります。一方、[同じ予定内のメッセージ ID は一意](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/schedule/schedule/src/storage.ts#L39-L45)です。閲覧したページで重複を検出したら、全項目が同じでも該当行は照合不可にします。未閲覧・削除済みの記録や API が返さない属性は検証できません。共有ターンの正常終了を各指示の達成とは扱いません。[手動の場合も基準時刻が入る](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/schedule/schedule/src/types.ts#L396-L416)ため、時刻や本文から同一回を推定しません。
- 実行・再送・取消・通知・権限追加はありません。別の配信 ID にまたがる二重実行防止や、[キュー・再試行・子処理をまたぐ絶対期限](https://github.com/harupipipipi/DSH-tobkiri/issues/43#issuecomment-7630311074)の適用は別途ホストの契約が必要です。エラー文や待ち時間からタイムアウトを推測しません。

## 合成テスト

Node.js 22.19 以上。単体テストは ID の衝突、まとめて配信された予定、ページの境界、入力待ちと実行中の区別、権限失効・接続断・所属変更による表示の破棄を扱います。実 Web のテストはビルド後、信頼できる公式 DSH 0.3.0-rc.1 の依存先と Chromium を指定します。

```sh
DSH_MODULES=/path/to/node_modules CHROMIUM=/path/to/chromium npm run test:web
```

一時プロファイルだけに停止中の予定と合成2会話を書き、公式 Web にビルド済みの配布ファイルを読み込ませます。未受理、開いたままのターンの復旧、中止、失敗、正常終了を UI から照合し、別ポートで再起動して再確認します。予定・対象会話のファイルが変わらず、標準 Web が初期化する空会話を含めてもターンが増えないことを検査します。実アカウントやプロバイダーは使いません。
