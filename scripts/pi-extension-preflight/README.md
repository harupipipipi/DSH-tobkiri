# Pi 拡張の移植前チェック（静的診断のみ）

Pi のソース1件から、移植前に調べる箇所を行・列で探します。**DSH の互換ブリッジではありません。** 読み込み、インストール、実行、変換、許可、安全性の判定はしません。DSH の設定・プロファイルや拡張の保存場所を知る必要もありません。

## 使い方

このディレクトリで Node.js 24.12 以降を使用。依存は Acorn 8.19.2 のみで、ルートのインストールには追加しません。事前にキャッシュされた依存がある場合のオフライン手順：

```sh
npm ci --offline --ignore-scripts --no-audit --no-fund
npm test
node --disable-warning=ExperimentalWarning cli.mjs --stdin ts < selected.ts
node cli.mjs --stdin js --json < selected.js
```

ファイルを指定するのはリダイレクト部分だけです。UTF-8、32 KiB までの **1ソース** を標準入力に渡します。ディレクトリ検索、依存解決、ソースの import・評価、ネットワーク、レポートの保存はしません。パス、ツール名、利用者の文字列や構文エラーの原文は出力しません。出力には個数・行列位置・同名関係・既知の分類が含まれます。実行中のコードに対する隔離機能や信頼の判定ではありません。

例（以下は入力テキストの例で、実行用のツール定義ではありません）：

```js
export default function (pi) {
  pi.on("session_start", () => {});
  pi.registerTool({ name: "example", parameters: {}, async execute() {} });
  pi.registerTool({ name: "example", parameters: {}, async execute() {} });
  pi.on("session_start", () => {});
}
```

3行目と4行目は同じ `T1` として表示され、4行目は「前の候補 #2」を指します。開始イベントは同種の候補1・2と表示します。番号は入力内でのみ有効です。Pi 1.0.0 は同一拡張の同名ツールを後の定義で置き換える一方、異なる拡張を集めるときは先の拡張が優先されます。DSH は同一スコープの重複を拒否します。この診断は**同じ入力内**の直接登録候補だけを比較し、別のファイルや有効な DSH 設定との優先度は推定しません。

## 読める構文と限界

- JS の ES module、または Node の型除去で表現できる TS。単一識別子を引数に取る `export default function` か、同等のブロック本体の関数式・アロー関数が対象。型検査は行いません。
- 関数本体の直接の呼び出し文と、1個の定数への直接代入を確認します。`registerTool` の直接のオブジェクトリテラルと文字列名に匿名IDを付与。予約名、組み込み名との重なり、同名候補、定義形の再確認を示します。DSH 側の出力スキーマ・描画関数や引数変換の適合は検証しません。
- `on` にイベント名の文字列と関数を直接指定した場合、開始・終了、ツール前後、入力、Agent 開始前、送信前、ストリームを分類します。解除関数を定数に代入した記述も区別します。順番は同種の直接記載順であり、実際の発火・実行順、解除、権限、コールバック本文は分かりません。
- 依存、ファクトリ外の文、別名・条件分岐・動的登録、他の API などは確認範囲外です。入れ子の登録や import 先は追いません。ツール名が一致しても、コードが実行されることや、両方の登録が成功することを意味しません。
- 終了コード0は **候補一覧を作れた** という意味のみ。候補一覧の JSON は `status: "manual-review"` です。入力エラー、構文非対応、対象外のファクトリ、80件超の場合は終了コード2と固定のエラーのみで、部分結果は返しません。

## 比較根拠

Pi **v1.0.0** は[公開型](https://github.com/earendil-works/pi/blob/a13d35a742c6ef8462812a28fbe1d8c8b7431c32/packages/coding-agent/src/core/extensions/types.ts#L1540-L1628)、[登録処理](https://github.com/earendil-works/pi/blob/a13d35a742c6ef8462812a28fbe1d8c8b7431c32/packages/coding-agent/src/core/extensions/loader.ts#L271-L300)、[拡張間の優先順](https://github.com/earendil-works/pi/blob/a13d35a742c6ef8462812a28fbe1d8c8b7431c32/packages/coding-agent/src/core/extensions/runner.ts#L628-L639)、[イベント順](https://github.com/earendil-works/pi/blob/a13d35a742c6ef8462812a28fbe1d8c8b7431c32/packages/coding-agent/docs/extensions.md#L97)をソース比較しました。Pi 本体や第三者拡張の実行試験ではありません。

DSH **0.3.0-rc.1** では、[登録とスコープ](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/tools/src/index.ts#L155-L177)と[予約名・出力要件](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/tools/src/entries.ts#L40-L57)を参照しました。[Pi 拡張の設計](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/.agents/notes/proposed/feature/2026-10-03-pi-extensions-bridge.md#L1-L35)は提案であり、[組み込みツールの差](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/.agents/notes/proposed/feature/2026-10-03-pi-extensions-bridge.md#L57-L62)を検討する参考です。モデル用の pi-ai 接続や DSH プラグインの版・依存管理を扱うものではありません。
