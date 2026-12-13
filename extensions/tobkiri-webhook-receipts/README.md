# Webhook 受信記録（読取専用）

[移行先 #84](https://github.com/harupipipipi/DSH-tobkiri/issues/84) のうち、受け付けた入力と実際に終了したターンを区別するための任意の Web 拡張です。**外部への返信機能ではありません。** 既存の Webhook や会話を変更せず、再実行・再送・取消・転送もしません。

## 使い方

Webhook 由来の会話があるローカル DSH Web 向けです。Webhook 本体や受信経路の追加は不要です。このディレクトリでビルドします。最後のコマンドだけが指定プロファイルを変更します。

```sh
npm ci --ignore-scripts
npm test
npm run build
dsh plugin --profile web add "file:$PWD"
```

サイドバーの「Webhook 受信記録」で、既存の会話を **1～4件** 選び、「選んだ記録を照合」を押します。会話の更新時刻は選択を手助けするためだけの情報で、イベントの受付時刻ではありません。再照合するまでスナップショットは変わりません。解除は `dsh plugin --profile web remove tobkiri-webhook-receipts` です。

| 表示 | 判断材料 |
| --- | --- |
| 受信箱に記録 | [公式ルールの生成する入力](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/webhook/src/session.ts#L107-L139) が新規のルート会話の次ターン用受信箱に入った記録。HTTP 受付とは別。 |
| 取り出し・入力 | [キューの変化](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/src/inbox.ts#L195-L208) に続き、同じ発言 ID・由来・本文の入力が最初のターンのステップ1に追記されたか。置換や再挿入の対応が曖昧なら保留。 |
| 正常終了・取消・失敗など | 上記のターンに対応する [turn/end の理由](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/session/src/types.ts#L198-L233)。[入力なしで正常終了](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/src/agent.ts#L333-L349)する場合もあるため、その場合は成功扱いしない。処理前のキュー取消、ターン取消、中断は別。 |
| 応答本文の記録あり | 正常終了を確認できたターンの最後のステップで、空白以外の本文が追記され、対応する保存ストリームにもテキストの記録がある場合の位置。中断断片、試行のみ、ツール要求、推論だけの出力は含めない。結果の正しさや課題の達成は判定しない。 |
| 終了記録あり・実行結果との対応は不明 | 入力と終了の位置は残し、正常終了や応答を断定しません。別の入力が同じターンに入った場合、試行だけの場合、経路・終了理由の欠落や矛盾などが対象です。 |
| 重複 | 選択内で provider・source・deliveryId・ruleId の4項目が同じもの。配信だけが同じで規則が違う場合は別表示。同じイベントか、実行が一度だけか、別の記録がないかは保証しない。 |

## 読み取りと限界

- 正常終了の判定は公式の [入力と試行](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/src/agent.ts#L445-L565) と [経路記録](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/src/agent.ts#L647-L705) に合わせた狭い条件です。初回ターン内で、各ステップのモデル発言が一つずつ確定し、経路が一致し、最後に明示的な `finish: stop` と `turn/end: completed` が揃った場合に限ります。途中での [出力上限](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/src/agent.ts#L355-L360)、別入力の追加、置換、ツール要求だけでの終了、終端省略時の既定値は正常と断定しません。標準の runtime-context スナップショットは別入力に数えません。ストリームの種別と終端を確認しますが本文の復元や一致検査、ツールの実行結果の検証は行いません。
- [owner の開始画面](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/remote-access/README.md#L48) とローカル接続の両方が必要です。開始画面は表示上の条件で、認可は既存の Gateway が行います。一覧に掲載中の未アーカイブ会話に限り、権限を確認します。再接続後は結果を破棄し、ページを再読み込みするまで照合しません。
- `webhook-<UUID v4>` という名前を候補の絞り込みだけに使用します。[session/follow の初回スナップショット](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/session-controller/src/web/controller.ts#L32-L77) を各1回だけ読み、`activate: false` のまま購読を終了します。履歴が一部でも欠ける場合、世代4以外、分岐、途中の変更などは保留または対象外です。1件につき128メッセージを要求し、前ページあり・4,096イベント超は判定しません。応答のバイト数の制限ではありません。
- 元の応答には会話内容や投影情報も含まれます。送信元・配信 ID・規則・入力・応答・エラーの原文は画面の結果や独自の保存先に残しません。発言の比較は一時的にメモリ上だけで行います。ほかの拡張の送信履歴は調べません。
- [公式 GitHub アダプターの 202](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/webhook-github/src/handler.ts#L99-L122) は内部への引き渡しを示すだけです。[公式の規則と責任範囲](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/webhook/README.md#L27-L41) では同じ deliveryId の配信が再度ルールを呼び得ます。会話を作らなかった配信や、受付前の署名検証・拒否はこの画面では追えません。
- 移行元 [#65](https://github.com/harupipipipi/tobkiri/pull/65) と [#94](https://github.com/harupipipipi/tobkiri/pull/94) が扱う外部返信は未実装です。公式配信 ID や署名済み入力だけから、応答先、許可された内容、期限、一度だけ消費できる返却権を決められません。外部返却にはそれらの事前束縛・撤回と、送達不明時にも勝手に再送しない契約が必要です。

## 合成テスト

Node 24.24.0、公式 `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87` の信頼できるチェックアウト、公式 DSH 0.3.0-rc.1 の展開済み依存、Chromium を使用。ユーザーのプロファイルや認証情報は不要です。

```sh
export DSH_SOURCE=/path/to/deepseek-harness
export DSH_MODULES=/path/to/dsh-install/node_modules
export CHROMIUM=/path/to/chromium
npm run test:official
npm run test:ui
```

- `npm test`：正常停止、失敗した試行のみ、出力上限との矛盾、同一ターンへの別入力の4件を同時照合します。構造の矛盾・上限、重複と別規則、権限喪失、未確定や空の応答も合成フレームで確認します。
- `test:official`：Webhook の公式ソース3ファイルをハッシュ照合し、合成配信をそれぞれ一度だけ実行。実際の AgentLoop・SessionController・Gateway・一時 JSONL に通し、再起動後も会話を起動せずに同じ結果が読めることを確認します。応答、権限プリセット、Workspace、タイトル、添付などは固定の代替です。認証・HTTP アダプター・実モデルは起動しません。
- `test:ui`：ビルド済みクライアントを公式 ClientModuleSystem と SlotCore に読み込み、オフラインの Chromium で選択、照合、消去、接続リセットを確認します。接続、一覧、画面権限、履歴フレームはテスト用です。公式 Web サーバー経由の結合、実サービス、デスクトップは未検証です。
