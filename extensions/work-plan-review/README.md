# 作業プランの照合（DSH Web、手動・読取専用）

[Issue #16](https://github.com/harupipipipi/DSH-tobkiri/issues/16) のうち、会話の現行 Goal と Todo、Team の担当・依存、入力待ちと予定件数を一画面で照らし合わせる任意拡張です。**人間の所見を表示するだけです。独立した評価者や10分ごとの自動レビューはありません。** 新しいプラン台帳も作りません。

## 使う

公式 DSH 0.3.0-rc.1 と依存を用意し、このディレクトリで実行します。

```sh
dsh plugin --profile web add "link:$PWD" --offline --ignore-scripts
dsh web --host 127.0.0.1 --no-open
```

1. 通常の会話を選び、右サイドバーのガイドから「作業プランの照合」を開きます。「現在のプランを読む」を押すまではデータを取りに行きません。
2. Goal の版・状態と、Todo の現行一覧、Team の担当記録を見比べます。**同じ会話にあるだけで、Goal と各項目の対応が確定するわけではありません。** 有効な予定があっても、レビュー予定や実行中、成功という意味ではありません。
3. 対象と所見を選び、自分で確認した事実を書きます。例えば「Goal v2 は新形式を要求しているが、確認したテストは旧形式のみ」なら、テスト名・版と修正案を書き「逸脱」を選びます。「最新版と照合して表示」を押すと、Host の状態を再読込して同じ版のときだけ、手元に所見を表示します。担当には送りません。
4. 照合結果が不要になったら「表示と入力を破棄」を押します。別の対象・所見へ切り替えても入力は消えます。解除は Web を停止後、`dsh plugin --profile web remove dsh-tobkiri-work-plan-review`。利用中はリンク元を移動しないでください。

| 手動の所見 | 表示に必要なもの |
| --- | --- |
| 順調 | 有効な Goal、進行中の Todo、または進行中で担当あり・依存解消済みの Team 項目。理由と自分で確かめた根拠を明記。Goal が停止・保留・完了、または会話に転送中の入力待ちがある場合は選べません。 |
| 根拠不足 | 不足の理由。確認できない結果を合格とはしません。 |
| 入力待ち | 判断理由と、同じ会話への承認・質問待ちが照合時点にもあること。特定の項目への対応付けは本人の判断です。 |
| 逸脱 | 対象、状況、確かめた根拠、修正案。提案を Goal やチャットには反映しません。 |

Goal と Todo の片方だけでも利用できます。両方が空なら判定しません。Team 無効時の担当は過去の記録としてのみ表示します。完了の記録、担当、自己申告を実行・成功・権限の証明には使いません。

## 版と読取範囲

- ループバック Web で、所有者かつ会話と Workspace の両方にアクセスできる、既に開いた通常の会話が対象です。所属が曖昧、アーカイブ、派生会話、非所有者、未登録・不一致のデータは拒否します。代理で会話を開いたり、過去の本文を走査したりしません。
- [Goal の現行値](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/goal/goal/src/index.ts#L271-L283) を、[同じ末尾番号の投影](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/session/session-projection/src/index.ts#L561-L579) と照合。継続の有効・解除はその Host の観測値です。[Todo](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/todo/tool-todo/src/index.ts#L153-L171) は全置換で次の turn/start に消えるので、末尾番号と一覧内の順番で区別します。同じ文言でも同一視しません。[Team](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/team/agent-team/src/types.ts#L78-L104) の失敗時に古い値を流用しません。
- [予定](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/schedule/schedule/src/index.ts#L345-L357) は Workspace の読取側からこの会話宛の稼働対象だけを数えます。全体カタログ、予定本文、停止・登録 API は使いません。サービスがなければ不明です。[入力待ち](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/session-controller/src/state/controller.ts#L164-L171) は Gateway で転送中の種別別件数です。0 件でも個別の解決や承認を意味しません。
- 要求は会話 ID と表示中の末尾番号だけです。返すのは上記表示用のテキスト・版・状態・件数と一時的な比較値です。Team の詳細説明、書込範囲、予定名や ID は返しません。Todo・Team 各256件、応答 JSON 65,536 UTF-16 単位以内。上限や検証を満たさなければ結果を出しません。
- 所見や根拠はこのパネルのメモリにだけ置き、送信・独自保存しません。会話履歴の更新、再読込、パネルを離れる、接続リセット、初回読取から2分で破棄します。履歴に残らない予定や待機の変化は再照合時に判別できる範囲のみ。別の予定変更でも安全側に失効することがあります。**リアルタイム監視、永続化の保証、変更操作の承認ではありません。**

## 検証

```sh
node --test test/*.test.mjs
node test/real-web.mjs /path/to/prepared/node_modules /path/to/chromium
```

Node 24、pnpm、Playwright 1.62.1、Chromium 152、展開済みの DSH 0.3.0-rc.1（CLI・Cordis・Session Store・JSONL・Typert を含む）を使用。Web 試験は一時ディレクトリに合成4会話を作成し、本拡張と試験用の別プラグインをオフライン導入します。試験用の固定操作は同一 Host の公式 Goal・Team API と登録済み todo_write の定義を直接使います。モデルの判断やツール実行経路の試験ではありません。変更中に届く旧版応答の破棄、再起動後の状態、元ログの差分も確認します。実アカウント・外部モデル・実際の承認待ち・予定発火・Tauri は使いません。

## 残る範囲

独立評価と既定10分の予定、#2 の証拠連携、逸脱時だけ一度の担当通知、補足と目標変更の差分確認・反映は未実装です。権限、対象版、重複・期限管理を別途保証できるまで、自動実行や入力欄への差し込みはしません。
