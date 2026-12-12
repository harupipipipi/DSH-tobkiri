# テスト指示の選定と応答先の照合（試験版）

同じテスト指示が、登録モデルや実際の応答先によってどう選ばれるかを調べます。**通常会話の指示を追加・上書きしません。** 先に選択中のモデルで仮選定し、本人が通常送信した後で、登録側が確認したモデルと版に合わせて選定し直します。通常会話に選んだ指示を使ったという記録ではありません。

## 対応プロファイルでの操作

- `/promptfit preview units` で、単位の確認を自分で固定し、レイアウトだけをモデルの特性に任せます。`/promptfit preview grid bounds` のように両方指定しても構いません。テスト用の文面は [exercises.json](exercises.json) の v1 です。任意の文面・ファイルは受け付けません。
- 5 分以内の次の手入力 1 件だけを照合対象にします。コマンドはモデルを呼びません。実際に通常の送信操作をする場合は、そのまま普段の送信先・料金が適用されます。
- `/promptfit result` の結果行を開くと、要求モデル・応答モデル、両方の版、対象ターン、完了時刻（UTC）、指示セットの版、各区画の候補と採点理由が分かります。応答元や版が確定しなければ照合不可です。
- `/promptfit cancel` は照合だけを取り消します。通常の送信を止めたり、既存記録を消したりはしません。新規の仮選定、モデル・設定・権限・プリセットの変更、期限切れ、セッション終了や再起動でも以前の照合は使えません。初回の通常送信でプリセットが初めて確定した場合も、プレビューを取り直してください。

| 目的 | 指示 ID | タグ | 優先度 |
|---|---|---|---:|
| layout | grid | format.strict, format.columns | 5 |
| layout | steps | instruction.explicit, format.steps | 5 |
| layout | plain | 予備 | 0 |
| check | units | check.units | 3 |
| check | bounds | check.bounds | 3 |

各区画 1 件までの本人指定が最優先です。残りは好むタグの重みから避けるタグの重みを引き、差が正なら優先度を加算します。合計点、優先度の降順、最後は ID の昇順で 1 件に決めます。正の候補がなければ予備、予備がなければ選定なしです。組み込みの必須指示や権限は候補に入れません。

## 登録側の接点

DSH 0.3.0-rc.1 の登録済みアダプターを所有する信頼済みプラグインから、`commands` と `llm` を inject して `installPromptFit(ctx, catalogFor)` を 1 回呼びます。申告できるのは所有者だけです。標準アダプターの登録を横取りせず、モデル探索、認証情報の取得、履歴照会はしません。

- `catalogFor(sessionId, provider, model)` は同期・通信なしの参照です。`generation` は登録情報、版、適用範囲や許可が変わるたびに新しくする `Symbol()`、`expires` は期限の Unix ミリ秒です。`provider` と `requested` はそのプロファイルの登録済みルートとモデル。`models` は照合が許された同一事業者内の受け手（要求先自身を含め最大 16 件）。各項目は公開用の `id`、数値の版 `version`、`approved: true`、`traits` を持ちます。複数候補の存在は送信・再試行・ルート変更の許可になりません。
- 事業者と各モデルに `traits` を指定します。例：`{ prefer: { 'format.columns': 60 }, avoid: ['format.steps'] }`。配列は各 100、整数は 1～100。モデルの個別指定は同一タグの事業者設定に優先します。明示的に特性なしなら `{}`。不正値、未知のタグ、同一階層内での重複・矛盾は自動補完しません。
- 登録関数が返す `observe` に、実アダプターが照合可能な単一応答の完了直前だけ `observe({ sessionId, signal }, { generation, provider, model, version, attempts: 1, kind: 'verified-response' })` を通知します。`model` と `version` は要求先からの推測ではなく、確認した応答先です。応答元の確認は所有者側の責任です。再生、追加試行、版未取得などは通知しないでください。合成試験の例は [test/host.mjs](test/host.mjs) です。
- 公開用の識別子・版・得点・既知タグと時刻などの根拠だけを結果にします。コマンドの引数は記録せず、結果は [DSH 標準の記録](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/interaction/commands/src/index.ts#L372-L387) に残ります。照合の一時状態は最大 16 会話、5 分間。単一の通常手入力、推論設定の明示なし、ツール呼出しなしの成功ターンだけを対象にします。

## なぜ未適用か

[区画の組み立て](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/src/agent.ts#L291-L300)は[経路確定と system/message の記録](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/src/agent.ts#L430-L447)より前です。応答後の事実を先取りしたり、通常の履歴にテスト指示を残したりしないよう、現在の実装は選定理由の確認に限定しています。標準アダプターからの確定版の取得と、許可を保った単発の注入は未実装です。

## 試験

ホストと同じ `@deepseek-ai/dsh-llm@0.3.0-rc.1` が解決される環境で、このディレクトリから実行します。

```sh
npm ci --ignore-scripts --legacy-peer-deps --no-audit --no-fund
npm test
npm run test:web -- /path/to/dsh/lib/bin.js /path/to/chromium
```

Web 試験は使い捨てのローカルプロファイルと合成アダプターだけを使います。一致、代替、不一致、復旧、取消と、閉じた後の記録を確認します。実サービス・実認証・課金・Tauri の試験ではありません。
