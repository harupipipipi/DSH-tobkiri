# Goal の条件と検証証跡

[Issue #2](https://github.com/harupipipipi/DSH-tobkiri/issues/2) の任意拡張です。[元要件](https://github.com/harupipipipi/tobkiri/issues/1532) と [同一ターンの旧版成功を使わない条件](https://github.com/harupipipipi/tobkiri/issues/1532#issuecomment-7167464174) に合わせ、特定の JSON 検証を本人が繰り返す経路を追加します。

**これは Goal 自体を合格にする仕組みではありません。** 標準の [Goal サービス](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/goal/goal/README.md#L56-L81) と [update_goal](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/goal/tool-goal/src/index.ts#L253-L310) は置き換えません。Goal の完了をこの結果に強制的に従わせる処理、継続の開始、エージェントの自動実験はありません。

## 導入

Linux、Node.js 24.24、公式 DSH 0.3.0-rc.1 のローカル Web と Native tool registry で動作確認しています。このディレクトリで配布物を作り、対象の Web プロファイルを確認した上で追加・再起動してください。

~~~sh
npm ci --ignore-scripts
npm run build
npm test
npm pack --ignore-scripts
dsh plugin --profile web add ./tobkiri-goal-evidence-0.1.0.tgz
~~~

取り外す場合は「dsh plugin --profile web remove tobkiri-goal-evidence」です。使わない Goal に検証を強制しません。

## 1 回の試運転と反復

1. 登録済みの未完了 Goal があるローカル会話で右サイドバーの「Goal の検証」→「この Goal で検証を開く」を選びます。現在の Agent と所属を確認できない場合、会話を勝手に起動せず拒否します。
2. 例として条件 ID を pages、達成条件を「目次に 3 章あること」、確認方法を「配列の件数」、直下の項目名を chapters、期待値を 3、試行上限を 4 として登録します。各条件について、期待どおりの小さな入力と対象の項目がない反例で試運転します。正例が合格し反例が不合格になっても、実際の成果物はまだ未実行です。
3. 検証したい **JSON 本文だけ** を自分で貼り付け、「この版を検証」を押します。例：

~~~json
{"chapters":["序","本編","結び"]}
~~~

4. 同じターンで 2 章だけの JSON に置き換え、もう一度押します。ツールの正常終了と条件の不合格が同時に記録され、別の版の合格で補いません。構文が壊れた入力や版が不明な入力は合格にしません。修正版でも同じ操作を繰り返せます。
5. 試行履歴を開くと、試行 ID・呼び出し ID・対象の SHA-256・Goal 版・ターン・履歴位置・観測・経過時間を確認できます。実操作や見た目の確認には「人による確認」で同じ対象版へのメモを残せます。メモだけでは判定不能のままです。

## 何を判定するか

| 表示 | 意味 |
| --- | --- |
| 未実行 | その条件をまだ検証していない、または現ターン・入力版の最新試行がない |
| 不合格 | 入力は読めたが、直下の項目がない、型が異なる、または値・件数が期待どおりでない |
| 判定不能 | 入力・対象版・実行権限・結果の照合が不十分、または人の確認が必要 |
| 合格 | その条件の最新試行の版と呼び出しが一致し、実際の観測も条件を満たした |

選べる自動判定は、単一の JSON オブジェクトの直下にある **配列の件数** と **文字列の完全一致** のみです。型変換、任意の式、ネストしたフィールドの探索、ファイルや URL の読み込み、シェル実行は行いません。文字列は正規化せず、入力版は画面のテキストを UTF-8 にしたバイト列の SHA-256 です。空白が変わっても別版です。入力欄の改行表現はブラウザーに従い、元ファイルとの一致や周辺ファイルの状態は証明しません。

毎回、新しい JSON として解析し、前回の結果を入力に使いません。目標は軽い同期チェックであり、外部実験の実行器ではありません。1 条件 1〜8 回の上限を設け、試運転は別枠で 1 回、条件は 1 Goal 版あたり最大 8 件です。配列の期待件数は 0〜500、文字列は 100 文字単位まで。対象は UTF-8 で 16 KiB、根を深さ 0 として深さ 12・値 2,048 個以内です。重複キーのある JSON は判定不能です。時間は手動で開始した個々のローカル配信を含む実測で、モデル利用料や高速化の推定ではありません。

## 権限・記録の境界

- [公式の Goal 投影](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/goal/goal/src/types.ts#L90-L123) を読み、Host で同じ live Agent、Goal ID、リビジョン、[ターンの境界](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent/src/index.ts#L339-L346) を再照合します。ターン外は直近のターンを参照します。既存の Goal・履歴を変更しません。
- 受付はループバックの認証済み所有者の同一 Origin POST だけです。画面からローカル Host へ条件と入力を渡し、外部サービスやモデルには送りません。秘密情報は入力しないでください。
- 試運転と検証は公式 [tools.execute](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/tools/src/registry.ts#L52-L91) を使用します。待機中の同じ Agent と Host が発行した 1 回限りの呼び出し ID に限定し、ツール引数は空、返却値は照合用ダイジェストのみです。呼び出しの結果が拒否・欠落・差し替えの場合は判定不能です。モデルの応答ではないため、架空の step や tool/call・tool/result 履歴を追加しません。
- 照合値は要素の取り違えを検出するためのもので、外部証跡を認証する署名ではありません。クライアントから合格や証跡を提出する API はありません。配信ポリシーが適用される同一プロセスの拡張は信頼境界内です。
- 条件、観測、確認メモ、ダイジェストは現在の Agent のメモリ内に限ります。対象本文は検証履歴に残しません。別画面の更新は「証跡を読み直す」で確認し、古い画面からの書き込みは拒否します。Goal 変更、Agent の破棄、再起動等で失効します。永続証明、全完了経路の強制、作業ファイルの自動取得には別の契約が必要です。

## 実 Web テスト

ビルド後、公式 DSH 0.3.0-rc.1 をインストールした node_modules と Chromium の絶対パスを指定します。

~~~sh
DSH_MODULES=/path/to/node_modules CHROMIUM=/path/to/chromium npm run test:web
~~~

使い捨て HOME・DSH_HOME と合成 2 会話を使用します。テスト専用の別プラグインから、モデルを呼ばずに合成ターンの開始・終了と Goal 改版を行います。画面で入力した条件を公式 Native ツール経路で照合し、1 つの開いたターンで旧版成功・現版失敗・対象不明・修正版成功を確認します。テスト用 IPC は配布物に含めません。
