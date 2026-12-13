# 圧縮前後の引継ぎ（読み取り専用）

[Issue #95](https://github.com/harupipipipi/DSH-tobkiri/issues/95) のうち、**最新の会話圧縮をまたいだ未確認項目と省略出力の参照を、元の記録から照合する**任意の DSH Web 拡張です。別の引継ぎファイルは作りません。再起動後も、同じ会話で同じ圧縮記録が読み込まれていれば再構成できます。自動再開やモデルへの引継ぎではありません。

## 導入・使い方

公式 DSH 0.3.0-rc.1 と依存パッケージを手元に用意し、このディレクトリで実行します。

```sh
dsh plugin --profile web add "link:$PWD" --offline --ignore-scripts
dsh web --host 127.0.0.1 --no-open
```

1. 確認する普通の会話を選びます。右サイドバーのガイドで「圧縮前後の引継ぎ」を開きます。開いただけでは照合しません。
2. 「圧縮記録を照合」を押します。表示する番号は、その会話内でのイベント番号です。引継ぎ v1 は表示形式の版、開始・要約・終了番号の組は圧縮の識別、照合範囲の末尾は Host で確認した版です。
3. たとえば「ツール #15 → 圧縮後に結果記録 #24」は、圧縮開始時点では対応が取れていなかった記録です。**実行成功を意味しません。** 中断時に本体が補った結果は「実行結果は不明」と表示します。承認の決定記録があっても、それを今の許可には使いません。
4. 表示は照合から 60 秒、または履歴や接続の変更で失効します。同じ会話 ID でも、接続先が差し替わった場合は以前の表示と処理中の照合を破棄します。応答の照合範囲が照会時・受信時の範囲と一致しない場合も不明です。必要なら再度照合します。圧縮の失敗・中断・欠落時に過去の成功分で代用しません。

リンク元を移動しないでください。解除は Web を停止してから `dsh plugin --profile web remove dsh-tobkiri-compaction-handoff`。

## 照合できること

- [圧縮の記録](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/compaction/compaction-basic/src/region.ts#L497-L516)：開始・要約・終了の ID と所有ターン、要約直後の置換イベントの参照列を照合します。圧縮範囲は数値の大小ではなく、実際の `shadowedSeqs` の順で確認します。前回の終了後に開始・終了のそろわない要約だけが残っていても、前回の結果を表示しません。
- [ツール](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/tools/src/batch.ts#L244-L266) は結果側の参照先とターン・ステップ、[承認](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/interaction/user-approval/src/types.ts#L32-L53) は監査用の要求 ID で対応を取ります。圧縮時に未確認だったものと、その後に記録されたものを分けます。[中断補完](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/session/src/repair.ts#L154-L195) の `TOOL_OUTCOME_UNKNOWN` は、圧縮より前に記録されていても結果不明のままです。
- [出力の省略](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/compaction/compaction-tool-result-pruner/src/index.ts#L157-L175) は、要約対象に該当する置換後の結果があり、直前の `compaction/prune`、元の結果、呼び出しまでの参照と、呼び出し・元の結果・置換後の結果のターンとステップが一致した場合だけ表示します。区間外や参照が欠ける場合は省略元を結び付けず、部分照合とします。別の範囲の省略、単なる長文や端末の切詰めは推測しません。
- [Gateway の読取](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/gateway/src/index.ts#L315-L321) は転送中の種別と Agent ID までです。照合時点の会話別件数は表示しますが、過去の特定の承認要求と結び付けません。転送記録の種別や承認先の ID が欠けている場合や、一覧が上限の 8,192 件を超える場合は件数を「不明」とします。0 件でも個別の解決・承認や非転送分の不存在を意味しません。

## 境界

ループバックの Web だけに登録します。所有者・会話と Workspace の所属・アクセス・読取前後の版を照合します。転送件数の取得後も同じセッションと版を確認します。Host ですでに開いている通常の会話だけが対象です。アーカイブ、子会話、継承履歴のある分岐、未接続や版の不一致では不明とします。本体が通常の会話を開く際に行う復元・修復とは別に、拡張から過去ページを取得したり、会話を起動したりしません。

拡張の RPC が送るのは会話 ID と既読込区間の番号です。Host はその区間の型・番号・照合用 ID 等のみを使い、会話本文、要約内容、推論、ツール引数・出力・格納先、承認理由・可否は参照しません。返信にはイベント番号・件数・定型の状態だけを含めます。最大 8,192 イベント、表示対象計 32 行、返信データ 4,096 ASCII 文字まで。古い履歴の不足は部分照合と明示し、異常時に推測で補いません。保存期間は独自には設けず、公式履歴は本体の管理のままです。

実行中かどうかや、個々の承認が現在も必要かは判定しません。端末の全文ファイルを探したり開いたりしません。モデル入力への差し込み、別途保存する引継ぎパケット、手順の再実行も対象外です。

## 試験

```sh
node --test test/*.test.mjs
node test/real-web.mjs /path/to/prepared/node_modules /path/to/chromium
```

単体は Node 24 のみ。固定された合成イベントで、新しい要約の欠落、別ターンの省略、判定欄の欠落、同じ番号でのセッション差し替え、転送件数の取得中の権限変更を確認します。実 Web は pnpm、Playwright（確認版 1.62.1）、Chromium、公式 DSH 0.3.0-rc.1 の展開済み環境を使います。CLI のほか `@deepseek-ai/` 配下の Cordis、Session Store、JSONL、Session Data Persisted、Session Projection、Token Meter、LLM、Compaction Basic、Compaction Tool Result Pruner が解決できるようにします。

隔離した合成データで、公式の省略器と `compactRegion` を使い、前の完結した範囲を実際に置換します。要約生成だけ固定値に置き換えています。ツール要求・承認待ちは合成イベントで、通常の自動圧縮がその時点で発火することを実証するものではありません。通常の Web 上で後続記録あり・中断時補完・圧縮なしの 3 会話、Host 再起動、60 秒失効、元ログ保持、拡張 RPC の混入なしを確認します。実アカウント、実モデル、実際のツール・承認は使用しません。
