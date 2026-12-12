# 1時間以上の間隔を伝える

[Issue #11](https://github.com/harupipipipi/DSH-tobkiri/issues/11) 向けの DSH Web 用の追加プリセットです。前の回答が完了してから本人の次の入力を DSH が受け付けるまで、**実時間で3,600秒以上**空いたときだけ、次の3項目を内部コンテキストに一度追加します。

```text
previous_completed_at: 2030-03-10T06:30:00.000+00:00
user_accepted_at: 2030-03-10T07:30:00.000+00:00
elapsed_seconds: 3600
```

値はすべて Host の記録から計算します。表示は UTC（+00:00）に統一し、秒数には必要ならミリ秒の端数を残します。ブラウザーの表示時刻、地域文字列、入力本文は値に使いません。時計が逆行したときや根拠が足りないときは追加しません。

## 試す

Node.js 22.19 以降・npm・pnpm と DSH CLI（検証版 0.3.0-rc.1）が必要です。リポジトリのルートから、既存の設定と会話を使わずに試す例です。

```sh
cd extensions/elapsed-context
npm ci --ignore-scripts
npm test
export DSH_HOME="$(mktemp -d)"
dsh plugin --profile web add "link:$PWD"
dsh web --host 127.0.0.1
```

初回の入力前に、新しい会話のモード選択から「1時間以上の間隔を伝える」を明示的に選びます。既存の標準モード自体の設定を変えるものではありません。標準モードに含まれるツールをこのプリセットにコピーすることもありません。解除は Web を止めた後、同じホームで `dsh plugin --profile web remove tobkiri-elapsed-context` です。専用プリセットで作った会話を再開するには、この拡張が必要です。

## 数えるもの・数えないもの

- **前の完了**：本人のユーザー入力を含むターンの最終ステップで、中断されずツール呼び出しを伴わない、空ではないモデルのテキスト回答が記録され、同じステップが終了し、同じターンが `completed` になった時刻です。途中の出力、ツール結果、エラー、空の完了ターンは基準にしません。[公式ループにはモデルを呼ばずに完了する経路があります](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/src/agent.ts#L340-L346)。
- **次の受領**：[SessionController が通常入力と識別](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/session-controller/src/index.ts#L282-L305)し、検証を経て [Inbox に初めて登録したイベント](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/src/inbox.ts#L296-L315) の時刻です。キーを押した時刻や HTTP 到着時刻ではありません。入力前のアップロードや受理前の検査を遡って推測しません。受理後の待ち時間は含めません。所有者以外の入力・RPC ID がない入力・再試行・システム由来・派生会話・完了前に届いた入力は対象外です。
- **一度だけ**：初回ステップの受付内容と実際の引き取り内容、メッセージ ID と RPC ID が一致する場合に限ります。[公式の永続化バリア](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/session/session-checkpoint-policy/src/index.ts#L56-L82) を使い、再試行時に同じコンテキストを追加し直しません。[標準の時刻コンテキスト](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/context/time-context/src/index.ts#L180-L225) と同じく、`<system-reminder>` で囲んだ独立した DSH の UserMessage に、本人の入力とは異なる専用の出所と `snapshot` を付けます。システム権限の変更でも、本文への追記でもありません。
- **後から残るもの**：一度追加した時刻は DSH の通常の履歴に残り、後続リクエストにも過去の文脈として含まれ得ます。専用の外部送信・モデル呼び出し・タイマー・ジョブ起動はしません。利用者が通常どおり会話を送信すると、そのとき選んだモデルには時刻が含まれます。履歴からの再構成に使う状態は DSH の投影キャッシュの対象で、時刻、状態、照合用の UUID を保持し得ます。本文は複製しません。
- **保守的な制限**：専用モード以外、同じモードへの他プラグインの追加、Host に標準の時刻プラグインを併設した場合は追加を見送ります。Web の通常の UUIDv4 だけを照合し、同じ ID の矛盾や会話内で4,096件を超える識別子を検出した後は、安全に重複判定できないため新しい時刻を追加しません。既存のログを変更して修復することはありません。

## 記録専用アダプターでの検証

```sh
runtime="$(mktemp -d)"
npm install --prefix "$runtime" --ignore-scripts --no-save @deepseek-ai/dsh@0.3.0-rc.1
DSH_RUNTIME="$runtime" npm run test:runtime
```

一時ホームの Web プロファイルに拡張をリンクし、公式 Loader、SessionController、AgentLoop、JSONL 永続化を使用します。ネットワークと実プロバイダーを止め、固定応答の記録専用アダプターと合成時刻で検証します。別プロセスからの再開、DST の切替、59分59秒＋準備待ち2時間、60分00秒、同一 RPC の再送、翌日、空ターン、通常モードの維持、Host の時刻プラグインとの重複を確認します。ブラウザーの見た目、実モデル、実利用プロファイルでのインストール、実時間を待つ試験は対象外です。
