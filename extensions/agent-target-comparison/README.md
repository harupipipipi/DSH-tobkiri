# @agent 候補を比較（DSH Web、読取専用）

[Issue #34](https://github.com/harupipipipi/DSH-tobkiri/issues/34) のうち、同じ ID のモデルと Agent を取り違えないための事前照合です。標準のモデルメニューで、**現在のモデル設定を変えず**にプリセットごとの違いを見られます。Agent をモデルとして登録・選択・呼び出す機能ではありません。

## 使い方

公式 DSH 0.3.0-rc.1 の Web 一式を事前に用意します。Host とこの拡張で同一の `dsh-scope`・`dsh-typert-protocol` が解決される環境が必要です。リンク元を移動しないでください。このディレクトリから：

```sh
dsh plugin --profile web add "link:$PWD" --offline --ignore-scripts
dsh web --host 127.0.0.1 --no-open
```

1. 標準のモデルメニューに現在の選択が表示される通常の会話を開きます。モデル未設定などで直接一覧が開く場合、標準メニューの追加欄は使えません。
2. モデル名 → **@agent 候補を比較** → **候補一覧を読む**。ここまで、拡張による候補読取はありません。標準メニュー自体のモデル一覧の取得は従来どおりです。
3. ID で候補を一つ選ぶと、現 Agent と登録された候補の世代、直下の登録ツール名の差、`workflow` の一部の必須欄、現会話の権限設定を表示します。例えば `standard` から `chat` では `workflow` が直下から外れます。`ptc` で直下が `run_code` の場合も、内部に Workflow がないとは判定しません。
4. 「同じ候補を再照合」で現在の登録内容を読み直します。Esc で標準メニューに戻ります。拡張を外すときは Web 停止後に `dsh plugin --profile web remove dsh-tobkiri-agent-target-comparison`。

## 判別できること・できないこと

- モデルは `{kind:"model", provider, id}`、候補は `{kind:"preset", id}`。候補 ID だけを表示し、説明・診断・設定 YAML・プロンプトを表示しません。モデルと同じ ID の場合は別対象と明示します。選択の保存、旧 Flow 参照の変換、呼出し先の切替はしません。
- [登録時](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/preset/agent-preset-registry/src/index.ts#L115-L186) に本体が起動した世代を [acquireScope](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/preset/agent-preset-registry/src/index.ts#L424-L436) で一時保持します。二つの読取で同じ世代のときだけ比較し、両方を解放します。表示する世代は Host 上の同じキーに付けた一時記号で、再起動を越える版・Flow の固定・権限・将来の実行を保証しません。
- [ツール登録一覧](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/tools/src/index.ts#L377-L389) を、会話側は稼働中の Agent、候補側は登録済みの世代で読みます。同世代でも会話固有の追加分があります。差は**名前の件数**であり、同名の定義変更や実行許可は不明です。表示する名前は `workflow`、`subagent`、`subagent_fork`、`ask_user_question`、`run_code` に限定。[入力・出力](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/workflow/tool-workflow/src/index.ts#L334-L406) は必須の script・meta と、結果またはジョブ ID の欄の部分一致です。同名ツールの提供元や互換性までは保証しません。
- 現在の権限は [公式の設定名](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/interaction/permission-presets/src/index.ts#L431-L438) のみ。候補の権限差・子実行・費用・同意・画像対応は不明。新たな権限や実行を要求しません。
- 通常のループバック Web で、所有者が既に開いた会話とその Workspace の双方を読める場合のみ。派生・アーカイブ・複数所属・不一致は拒否します。送信するのは会話 ID、末尾番号と候補参照（一覧時は null）だけ。英数字始まりの対応 ID 128 文字以内、候補 128 件、各ツール一覧 1024 件まで。壊れた候補と非対応 ID は省き、上限超過や検証失敗は結果を出しません。
- 画面を閉じる、会話の記録更新、接続の切断・交代、一覧読取から2分経過で表示を破棄。[公式の接続世代](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/connection/src/client/index.ts#L314-L327) が失われたら、候補と現設定を隠します。接続前と再接続中は読取不可。切断前の照会が後から成功しても表示せず、再接続したら手動で一覧を読み直します。
- 登録のリアルタイム監視はありません。登録変更の確認には再照合が必要です。読み取るのは既に導入済みの登録先のメタデータです。登録先が公開する読取関数は Host 上で動くため、未信頼の追加プラグインを安全にする仕組みではありません。

## 試験

```sh
node --test test/*.test.mjs
node test/real-web.mjs /path/to/prepared/node_modules /path/to/chromium
```

Node 24、pnpm、Playwright 1.62.1、Chromium 152、展開済み DSH Web 0.3.0-rc.1 一式を使用。実 Web 試験専用の一時プロファイルに、2件の合成会話・外部接続を持たないカタログ・登録回数を数えるプリセットを置きます。候補読取・比較の前後の起動と呼出し、未送信の下書き、同名 ID、会話切替、遅延応答、再起動、期限、ログ差分を確認します。試験用コードは配布対象外です。実サービス・推論・Workflow・実際のツール実行・Tauri は試験しません。

切断時の回帰試験は Node の `test/connection.test.mjs` です。配布用クライアントに合成の接続通知と遅延した照合結果を渡し、切断直後、再接続後、途中の切断画面を挟まない接続交代で、前の候補や権限設定が表示されないことを調べます。React の描画や実際の HTTP・WebSocket 切断の試験ではありません。

## Draft の理由

現行の [モデル選択](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent/src/model-selection.ts#L102-L121) はモデル経路を保持し、[Workflow](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/workflow/workflow/src/runtime-types.ts#L14-L43) はスクリプトを受け取ります。両者を本人の同意、対象版、入力範囲と権限に束縛できていません。保存 Flow の実行、単一モデル・人間・Fusion の切替、参加者別の来歴、費用・失敗・取消、画像の検証、内部出力の隔離とツール呼出しのストリーム整合・重複防止は未実装です。#4 のグラフ編集、#97 の定義編集や #54 の試行記録は行いません。
