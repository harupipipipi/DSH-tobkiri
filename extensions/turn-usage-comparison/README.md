# 実行記録の比較（DSH Web、読取専用）

[Issue #76](https://github.com/harupipipipi/DSH-tobkiri/issues/76) のうち、**手元で選んだ複数ターンの記録を、時間・モデル・ツールの目安と照合する**任意拡張です。比較を行うだけで、実行を制限・停止しません。親子を横断した予算管理や課金の確認には使えません。

## 使い方

公式 DSH 0.3.0-rc.1 と依存を用意し、このディレクトリで実行します。

```sh
dsh plugin --profile web add "link:$PWD" --offline --ignore-scripts
dsh web --host 127.0.0.1 --no-open
```

1. 通常の会話を開き、右サイドバーのガイドから「実行記録の比較」→「表示中の履歴から選ぶ」を押します。ここではブラウザに読み込み済みの境界だけを確認します。
2. 開始・終了ターンを両方選びます。途中のターンは飛ばせません。履歴末尾まで切れ目なく読めている区間から、最大32ターンかつ4,096イベントまで選べます。先頭が欠けたターンは対象外です。
3. 秒数、モデル確定記録数、ツール要求記録数のうち一つ以上を、1～999,999,999 の整数で入力します。空欄の項目は集計のみです。「選択した範囲を比較」を押して初めて Host に照会します。
4. 「目安への初回到達記録」と「公式の終了記録と内訳」を見比べます。たとえば2秒と3.5秒の2ターンを選び、目安を4秒にすると、計測分は合計5.5秒です。到達を初めて確認できるのは2ターン目の終了記録です。そこでの終了理由が「取消（ユーザー）」なら、**4秒で自動停止したのではありません**。

比較値や結果を独自保存しません。表示中に履歴が更新されたり接続が変わったりしたら、改めて範囲を選びます。再起動後も元の記録が残っていれば、再度同じ範囲と目安を選んで比較できます。解除は Web 停止後に `dsh plugin --profile web remove dsh-tobkiri-turn-usage-comparison`。導入中はリンク元を移動しないでください。

## 数えているもの

- **経過**は [turn/start と turn/end](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/session/src/types.ts#L283-L302) の記録時刻の差です。選択ターン内の待ち時間を含み、ターン間の空白・時計の逆行・終了記録なし・未知の終了種別・[中断後の補完](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/session/src/repair.ts#L44-L98) は合計に入れません。選択範囲でそれまでの最新時刻より前に始まったターンや、途中で時刻が逆行したターンの経過は不明とします。補完は元の最終時刻を再利用するためです。正確な実時間・CPU時間・課金時間ではありません。
- **モデルの確定記録**は [assistant/message と assistant/attempt](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/session/src/types.ts#L331-L355) の件数です。[公式の統計](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/session/session-stats/src/projection.ts#L132-L149) に合わせ、同じステップの assistant/message は最初の追加だけを数え、後の重複からトークンを補いません。メッセージを残さず終えた試行でも途中の出力があり得ます。逆に、[出力上限時に本文が空のメッセージが残る場合](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/session/session-stats/src/projection.ts#L6-L11) もあります。置換・リクエストヘッダは追加しません。[再試行の待機開始・待機通過](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm-retry/src/index.ts#L182-L188) は別欄です。再送そのものの証明ではないのでモデル件数には足しません。
- **ツールの要求記録**は tool/call の件数です。[送出可否の判断前に記録](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/tools/src/batch.ts#L154-L182) され、[未送出でも記録される場合](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/tools/src/batch.ts#L243-L281) があります。対応する結果を同一ステップ内の参照番号で分類します。通常の結果記録には拒否や失敗も含みます。送出前取消、結果不明の補完、結果記録なしを分け、開始記録なしの補完は別枠です。最大重複は結果未記録の要求が並んだ数で、実際の並列数ではありません。
- **トークン**は [TokenUsage](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm/src/types.ts#L182-L196) のうち assistant/message 直下にある usage.totalTokens が他の既知の項目と整合する分だけを合計し、計測件数も併記します。試行の内部ストリームは見ません。不明分を推定せず、金額にも換算しません。

[既存の会話全体の統計](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/session/session-stats/src/types.ts#L17-L44) と違い、選択範囲の記録を時系列順に比較します。目安は観測分についてだけ判定します。「到達を確認できず」は安全・予算内を意味しません。通常終了、ステップ終了、結果記録はいずれも作業成功や副作用の有無を保証しません。

## 対象・扱わない範囲

ループバック Web の所有者で、会話と所属 Workspace のアクセスを読み取り前後に確認できる場合だけです。既に開いている一つの通常会話に限定します。アーカイブ・親子や派生の判定が曖昧な会話・共有相手・前後で版が変わった場合・不整合な記録は照合しません。追加の会話や過去ページを開きません。

要求に会話 ID・選択範囲と末尾番号・整数の比較目安のみを使用します。応答には番号、計測値、定型の分類、目安と初回到達番号だけを含めます。メッセージ本文、推論、ツール名・引数・結果本文、認証情報、エラー文、経路名を参照・返送しません。

**実行全体の上限は保証しません。** [Agent Loop に標準のターン予算はなく](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/README.md#L216-L225)、[Workflow の上限も協調的](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/workflow/workflow-ptc/README.md#L149-L160) です。この範囲を単一の実行と見なすことはできません。子・別経路・内部再試行・実行中の消費は不明です。実行 ID による帰属、全経路への単一の事前予約、再起動後の残額、予算による停止理由の保存は未実装です。モデルやツールの呼出し、再試行、承認・権限変更も行いません。

## 試験

```sh
node --test test/*.test.mjs
node test/real-web.mjs /path/to/prepared/node_modules /path/to/chromium
```

Node 24、pnpm、Playwright 1.62.1、Chromium 152、公式 DSH 0.3.0-rc.1 の展開済み依存一式（CLI、Cordis、Session Store、JSONL、LLM のデータ構築関数、Typert）を使用します。実 Web は一時プロファイルに合成3会話を用意し、オフラインで導入した拡張から比較します。通常終了・再試行・取消と最大重複は合成ログです。中断済みログの補完は本体が実施し、再起動後も差分を確認します。実モデル・実ツール・実際の送出や決済・外部アカウントは使いません。
