# macOS CUA: 窓と観察版の契約試験 (#112)

**背景操作モードは未実装。実機評価は BLOCKED。** Linux 上で [元の調査依頼](https://github.com/harupipipipi/tobkiri/issues/1465) の最小再現だけを行う。既存の背景操作、アプリの同意、OS 権限、設定、承認を変更しない。仮想画面 (#15) や OCR (#51) の試験ではない。

## 再現

ローカルにある信頼済みの次の二つを使う。依存関係はこの試験から取得しない。

- `DSH_MODULES`: `@deepseek-ai/dsh-cua@0.3.0-rc.1` と `zod` を直下に含む npm の `node_modules` ディレクトリ。
- `DSH_SOURCE`: 公式 DeepSeek Harness の `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87` のソースルート。

両方を絶対パスで環境変数に設定し、このディレクトリで実行する（Linux、Node 24.24.0）。対象の JS と参照するソースの SHA-256 が変わったら、結果を流用せず再調査する。

```sh
node --permission --allow-fs-read="$PWD" \
  --allow-fs-read="$DSH_MODULES/@deepseek-ai/dsh-cua" --allow-fs-read="$DSH_MODULES/zod" \
  --allow-fs-read="$DSH_SOURCE/packages/experimental/cua-macos" \
  --test --test-isolation=none contract.test.mjs
```

公式の JS API と検証スキーマを使用。ディスパッチ先は合成データの `getCapabilities`、`getApp`、`getState`、`listActions` だけ。他の呼出しはテスト失敗。Swift と macOS プロバイダーはテキストとして参照するだけで、入力、画面観察、クリップボード操作、外部通信は行わない。

## 何を区別できるか

- **別窓**: 同じアプリ、同じタイトル・位置・AX 文字列の窓 101 と 202 を使う。101 観察後、202 観察後、101 再観察後の各時点で、101 の `listActions` が要求する窓と版は `[101,A1] → [101,B1] → [101,A2]`。[共有は上流の意図した仕様](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/cua/tests/api.spec.ts#L498-L515)。別窓に実入力が届いたという意味ではない。
- **同じ窓・古い応答**: 合成ディスパッチで 1 回目の読取応答を 2 回目より後に返すと、次の読取が使う版は `A2 → A1 → 再観察後 A3`。実 Host でこの順序が起きるかは未確認。[JS 側](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/cua/src/api.ts#L108-L130) は窓 ID やアプリハンドルが違う応答を拒否し、直前の観察も使わない。版は不透明な ID で、値の大小から新旧を判定できない。
- **文字入力**: [共通 Request](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/cua/src/protocol.ts#L83-L95) で `typeText` に窓 ID を指定できても観察版は指定できない。[macOS のキーボード能力](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/cua-macos/src/index.ts#L19-L30) はアプリ単位で、[Swift 側](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/cua-macos/native/Sources/CuaNative/RequestAdmission.swift#L8-L15) は窓指定を拒否する。空文字のデータをパースしただけで送っていない。アプリ単位への代替はしない。
- **IME・途中の前面化・成果**: [元の応答](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/cua/src/protocol.ts#L158-L164) の `focusedWindowId` が変わっても、同じ木なら `getAccessibilityTree` の返値は同じ。未確定文字の専用欄はなく、[活動通知](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/cua-macos/README.md#L90-L104) は実行中のプログラムを中断しない。[配送結果](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/cua/src/protocol.ts#L196-L202) の `foregroundChanged` は省略・不明・変化なし・変化ありを区別するが、[前後の比較](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/cua-macos/native/Sources/CuaNative/AXWorker.swift#L33-L43) だけでは途中の変化やアプリでの成果は立証できない。

## 実機試験への引継ぎ

次段では同意・プロセス世代・対象窓・観察版を操作直前まで同じ Host で照合し、古い読取完了で選択を戻さないこと。証明できなければ入力前に「背景では未対応」とし、前面化や共有入力に切り替えない。結果が曖昧なときは再試行しない。

この試験の合格は **上記の制約が再現できた** という意味。Mac の実ユーザー環境ではなく使い捨ての許可済み GUI fixture で、独立した観測による IME・修飾キー・ドラッグ・前面・Space・クリップボードの非干渉、対象再生成、取消、配送・効果・成果を確認するまでは提供しない。実機での操作回数は 0。
