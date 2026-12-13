# /retryaudit：再試行の内訳を確認する（試験版）

「429 の後で既に同じモデルを再試行したか」「制限の前に出力が始まっていなかったか」を、直近の記録から調べます。**別の送信先を登録・選択する機能ではありません。** コマンドはモデルを呼び出さず、標準の再試行を増減しません。

## 使い方

DSH 0.3.0-rc.1 の `@deepseek-ai/dsh-base` と Web アプリが入ったテスト用プロファイルに、このパッケージを `dsh-tobkiri-retry-audit` として導入し、同名の bundle を有効にします。既定プロファイルには登録しません。実際の読み込み例は [Web 試験](test/web.mjs) の `prepare()` です。

1. 対象の会話で処理の終了を待ちます。診断用の再送は不要です。
2. `/retryaudit` を選び、引数を入れずに Enter を押します。
3. 結果行を開きます。例えば次の記録なら、DSH が 1 回再試行して回復しました。初回は出力開始の記録がありませんが、相手が要求を処理しなかったとは分かりません。

```text
代替不可：429だけでは処理の受理状況が不明です。
ターン 3（完了）・ステップ 1｜DSH 上の要求先 A
同じ provider/model ID。再試行予約 1、開始 1、再試行上限 1。試行結果 2 件。
A1（seq 30）429 / RATE_LIMIT｜出力開始記録なし｜利用量不明
A2（seq 33）完了｜ブロック開始 +12ms、本文差分 +13ms｜報告 20 入力 / 2 出力 token
```

- A はそのステップ内の要求先の仮名です。記録上の provider/model ID の一致を照合します。資格情報、登録の版、ゲートウェイの先や物理的な送信先の同一性を証明するものではありません。
- [予約と開始](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm-retry/src/index.ts#L157-L189) はそれぞれ待機前と待機後の通知です。開始後でも送達は未確認です。試行結果は `assistant/attempt` または `assistant/message` の件数であり、HTTP リクエスト数ではありません。再試行が記録されなければ上限は推測しません。
- 予約だけなら「開始の記録なし」、開始通知後に結果がなければ「試行結果は不明」とし、試行結果件数には加えません。応答記録があっても終端が省略された場合は、[DSH 内部の既定値](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm/src/assembler.ts#L181-L189) を相手からの完了通知とはみなしません。利用量は同一試行の[最後の報告](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm/src/assembler.ts#L85-L88)だけを使い、途中値を加算しません。
- ステップ開始から各種の最初の出力記録までを示します。ツール要求の生成と `tool/call` の記録を区別し、実行や成功までは判断しません。入力 token は、通常入力とキャッシュ読み書きの合計です。報告がない・矛盾する場合は不明です。料金は算出しません。
- 現在の会話の最新の終了ターンの最終ステップだけが対象です。継承元のステップ、更新中の会話、順序・経路の矛盾、混在した再試行は照合不可です。上限は 256 イベントのステップ、終了後 32 イベント以内のターン終端、試行結果 12 件、試行ごとに圧縮ストリーム 4,096 レコードです。別ステップや別会話から補いません。
- [セッションの範囲読み取り](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/session/src/session.ts#L79-L99)はイベント全体を返します。診断は種別・時刻・連番・構造化した終了状態・利用量と照合に必要な識別子だけを参照し、本文・推論内容・添付・ツール引数や結果・エラー原文を参照しません。標準の [command/done](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/interaction/commands/src/index.ts#L372-L387) に表示結果は残ります。別の保存先は作らず、DSH 自身の既存履歴を消去・編集しません。

## 切り替えない理由

[準備時の選択](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/src/agent.ts#L612-L627) と [一度だけ使える呼び出し](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm/src/index.ts#L983-L1005) は固定されます。[失敗時の戻り値](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent/src/runtime-types.ts#L148-L150) は別経路を指定できず、[エラー型](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm/src/types.ts#L47-L62) に処理が未受理だったことを示す確定情報はありません。`RATE_LIMIT` と HTTP 429 が揃っても、候補順・本人の許可・合算上限・送信先を単発で固定した安全な切り替えは未対応です。[Issue #9](https://github.com/harupipipipi/DSH-tobkiri/issues/9) は未完了です。

## 試験

このディレクトリで `npm test` を実行できます。Web 試験には Node 22.19 以降、ローカルの Chromium、公式 DSH と同じ `@deepseek-ai/dsh-llm@0.3.0-rc.1` をテストファイルから解決できる環境が必要です。

```sh
npm ci --legacy-peer-deps --ignore-scripts --no-audit --no-fund
npm run test:web -- /path/to/dsh/lib/bin.js /path/to/chromium
```

Web 試験は使い捨てのローカルプロファイルで、同名モデルを持つ 2 つの合成プロバイダーだけを登録対象にします。合成アダプターの再試行上限は 1。通常成功、初回 429 後の成功、部分出力後・ツール要求開始後・出力前の 429、終了後の標準記録を検証します。実プロバイダーや実認証、課金、Tauri の試験ではありません。
