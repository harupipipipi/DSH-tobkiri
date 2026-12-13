# Team 試行台帳（手動版・Draft）

実行の再開と、記録の再開を区別します。この拡張で再開できるのは**記録だけ**です。公式 DSH の Team にすでに担当者がいるタスクと、本人が確認した試行を結び付けます。Agent を作ったり、担当権を付与・変更・延長・解除したり、実際の実行・再試行・停止を指示したりはしません。

[Issue #54](https://github.com/harupipipipi/DSH-tobkiri/issues/54) の部分実装です。公式の [Team はルート会話ごと](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/team/agent-team/README.md#L58-L78)で、[プロセス終了や失敗で担当権が自動解放される契約はありません](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/team/agent-team/README.md#L193-L203)。本拡張は Team サービスの [isEnabled と listTasks](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/team/agent-team/src/index.ts#L91-L149) だけを使って照合します。台帳を第二の実行管理システムにしません。

## 利用方法

1. 既存 Workspace の通常の会話で、公式の Team を明示的に有効にして担当者のいるタスクを用意します。右サイドバーの **Team 試行台帳** を開き、「担当と台帳を表示」を押します。無効な Team を台帳から有効にはできません。
2. 「この Workspace に固定の役割定義を保存」で、例として「校正班」「執筆,校閲」「1」を入力します。「再利用する定義」から選び、「この定義で記録を開始」を押します。新しく生成されるのは台帳の記録 ID です。
3. 公式タスクの ID・版・現担当を確認し、役割を選び、「割当と試行を記録」を押します。受領待ちになり、同じ定義を使う全会話の並行枠を 1 つ使います。受領を確かめたら「受領を記録」を選びます。「結果受領」は成否の検証ではありません。
4. 応答が失われたら「最新を確認」で受領済みの記録を照合します。画面は表示時点の情報です。再読込なしの自動更新・他の会話やブラウザーへの自動通知はありません。
5. 結果不明、記録から 30 分経過、Host / ルートの再生成、公式タスクの版・現担当の変化や消失は「要確認」です。期限は台帳上の確認期限で、公式の担当権の期限ではありません。枠は自動解放しません。実際の停止を確認したときだけ「停止を確認して取消記録」を選びます。失敗・取消後、同じ担当と版なら「次の試行を記録」で割当 ID を保ち試行 ID だけを更新します。別の担当や版に変われば、新しい割当が必要です。
6. 同じ Workspace の別のルート会話で保存済みの定義を選ぶと、役割と枠上限をそのまま使い、別の記録 ID・回数で始められます。定義は上書きせず、変更する場合は新しい名前で保存してください。未確定の試行がある回は、別の定義・次の回に切り替えられません。

## 境界

- ループバックの DSH Web、[所有者限定の Connection 経路](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/connection/src/rpc.ts#L145-L165)、書込み許可のある通常のライブ root、直接登録された Workspace に限定します。未登録・アーカイブ済み・子会話は対象外です。外部向けアドレスを許す Host は対象外です。
- 保存先は [Storage Domain](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/storage/storage-domain/README.md#L81-L95) の `tobkiri_team_attempt_ledger` です。Workspace ごとに定義名・役割・上限・定義 ID / 版 / SHA-256・回数、会話識別用のハッシュ・割当と試行の ID・公式タスク ID / 版 / 現担当 ID・時刻と手動状態を保持します。会話本文、タスクの説明、添付、モデル、資格情報は保存しません。名前・役割に機密情報を入れないでください。別の会話には定義・使用枠数のみを共有し、試行履歴は渡しません。
- 1 Host 内で保存を直列化し、会話の世代・台帳版・記録 ID・割当 ID・最新試行 ID を照合します。同一 Session・同一 ID でも [root Agent の登録](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent/src/index.ts#L542-L559) が別のオブジェクトに替わるか、元の [登録解除](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent/src/index.ts#L578-L599) を検知すると、古い画面からの更新を拒否します。未確定の試行は「要確認」のままです。
- 同名の担当者を取り違えないよう、表示名ではなく公式タスク ID・版・担当 ID で照合します。[公式の担当替えは版が進む](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/team/agent-team/src/task-board.ts#L192-L231)ため、同じ会話で記録済みの版より古いタスク、同じ版で担当者が違うタスク、一覧で ID が重複するタスクは新規割当・受領・結果の対象から外します。
- 別の Host と保存先を共用しないでください。公式 Team のログとこの台帳は別の書込みです。保存中に root や担当が交代すると、旧担当への記録だけが保存されても更新確認に失敗することがあります。再送せず「最新を確認」で照合してください。試行の記録は実行成功を示しません。
- 復元時は、同名の定義や ID の重複、世代の飛び、受領前の結果、結果受領後の再試行、時刻の矛盾、枠・件数超過、操作数と台帳版の不一致を検査します。矛盾した保存データは[台帳全体の読込みを拒否](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/storage/storage-domain/src/spec.ts#L58-L67)し、削除・初期化しません。Host の時計が直前の記録より前に戻った場合は、時刻が戻るまで取消の記録もできません。
- 1 Workspace に定義 16 件、記録 96 回、試行計 512 件まで。1 定義の役割と並行枠は各 8 まで、1 回 32 割当、1 割当 16 試行まで。削除・自動整理機能はありません。未確認の枠は元の会話でのみ閉じられます。元の会話を開けない場合、枠が残ります。
- [追加要件](https://github.com/harupipipipi/DSH-tobkiri/issues/54#issuecomment-7644606599) の Profile / Member / Manager / Department / Pool 参照、権限の合成や採用・変更計画は扱いません。役割名は表示用で、対応する Agent や権限を推定しません。Profile Mode、Fusion、Goal、worktree、履歴や Workspace の共有方針を変更しません。実行の並行制限や重複防止ではなく、手動記録の制限です。

## 導入例とテスト

Node.js は DSH 0.3.0-rc.1 の対応版を使用します。以下は開発用の別ホームを使った任意の手動導入例です。インストールには npm、pnpm、DSH CLI が必要です。リンク先のディレクトリは動かさないでください。

```sh
cd extensions/team-attempt-ledger
npm ci --ignore-scripts
npm run build
npm test
sandbox="$(mktemp -d)" &&
  DSH_HOME="$sandbox" dsh plugin --profile web add "link:$PWD" &&
  DSH_HOME="$sandbox" dsh web --host 127.0.0.1
```

独立して準備した DSH 0.3.0-rc.1 の npm prefix（直下に `node_modules`）と Chromium を指定すると、実 Web の合成テストを実行できます。

```sh
DSH_RUNTIME=/path/to/runtime CHROMIUM=/path/to/chromium npm run test:web
```

試験では一時ホーム内に公式 Session API で 2 会話と Team タスクの合成イベントを作ります。Web を実際に再起動し、定義再利用・担当の分離・並行枠・旧試行の拒否・不明・取消・再試行・同時記録・失敗・受領応答の紛失と再読込を確認します。実 Agent の起動・割当・停止、実アカウント、実ユーザーの設定や会話、実モデル、外部送信は試験に使いません。
