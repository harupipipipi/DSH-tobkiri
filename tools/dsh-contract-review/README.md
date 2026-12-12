# 表示設定の上書きを、適用前に比較する CLI

同じ `ui-theme` 行を 2 つの宣言が上書きすると、後の `config` が前の
**オブジェクトごと**置き換えます。サンプルでは表示色が light → dark に変わる
だけでなく、前の `fontSize: 17` が消え、公式の既定値 14 に戻ります。
この CLI は失われた値と競合した値を分け、文字サイズを両方残す light 案・dark 案を比較します。

**レビュー用の静的な提案です。** DSH のホームやプロファイルを探さず、候補拡張を
読み込まず、通信・書き込み・承認・インストール・自動適用をしません。
失敗・中止時も元構成は変わりません。ユーザー設定が優先される実画面の予測ではありません。

## 試す

Node.js 22.19 以降。公式の固定依存がない場合のみ、このディレクトリで
`npm install --ignore-scripts`（依存取得のみネットワークが必要）。
診断はローカルの標準入力だけで動きます。

```sh
npm test
node review.mjs < examples/appearance.json
node review.mjs < examples/disagreement.json
node review.mjs --cancel
```

1. `before` は指定順で合成した設定の有効値。各 `claims` の `different-values` は
   明示値の不一致、`removed-by-later-config` は後の宣言でキーが消えることを表します。
   `no-conflict-in-scope` は指定範囲内だけの判定です。
2. `proposals` は独立の仮バンドル名、対象 2 件の版固定、適用順、各手順の根拠、
   検証結果と仮合成後の `after` を含みます。元の行を変更せず、メモリ内の末尾に
   同じ ID の設定行を重ねて検証します。`keeps-current-display` は設定が変わっても
   4 項目の有効値が変わらない案です。候補の先頭を自動選択しません。
3. 比較して選んだ案の `reviewId` を 64 桁のまま手入力し、
   `node review.mjs --pick <reviewId> < examples/disagreement.json` の
   `<reviewId>` 部分だけ置き換えます。**同じ入力**で再検証し、
   `selected-for-review-only` と選択 ID を返します。資料だけの差し替え、適用順・
   版・空白の変化も以前の選択を無効にします。取り消すには `--cancel`
   （標準入力を読みません）。選択は保存されず、常に `approved: false`、`applied: false`。
4. 終了コード 2 は `blocked`（依存・公式スキーマ不適合等）または
   `refused`（未対応の入力・版ずれ等）。検証できない場合に成功案は出しません。
   終了コード 0 は診断・選択・中止が完了した意味で、競合なしの保証ではありません。

## 自分で宣言を用意する場合

[資料なし](examples/appearance.json) / [相反する資料あり](examples/disagreement.json) を参照。
公開可能な宣言だけを本人が選び、設定・ログ・資格情報やパッケージ全体を渡さないでください。
結果には公開 ID・版・範囲・対象の色とサイズ、ハッシュが含まれます。

- `dsh-display-review/1`、UTF-8 JSON 64 KiB 以下。`JSON.stringify` と空白以外は同じ
  表記に限定し、重複キーを拒否します。`runtime` は `0.3.0-rc.1`。
- `layers` は適用順に 2 件。異なる短い公開 ID（英小文字から始まる英小文字・数字・
  ハイフン、スコープなし）と固定版、`dsh.manifestVersion: 1`、バンドルの patch 宣言、
  展開済み JSON の `patch` 1 行。`ui-theme` の `preference` と
  `fontSize` / `codeFontSize` / `terminalFontSize` 以外は扱いません。
- `engines.dsh` と `peerDependencies` は任意。相手の公開 ID、公式
  `@deepseek-ai/dsh`・`dsh-web-app`・`dsh-client-ui-theme` の同スコープの
  ピアだけを比較します。版は `1.2.3` や `0.3.0-rc.1`、要件は固定版または
  `^`、`~`、大小比較などの単純な範囲（最大 2 条件）。
  公式が `engines.dsh` を優先する場合も、未充足のピアを含む案は出しません。
- `manifest.tobkiriReview` はこの入力形式独自の任意宣言です。版 1・
  `docs/<短い英数字名>.md` 配下 1 階層のキーだけを、同じ層の
  `document: {kind, path, base64}` と照合します。キーから実ファイルを開きません。
  `kind` は `file`、中身は Base64 で包んだ 8 KiB 以下の UTF-8 平文。
  URL を開かず、Markdown・コードを実行しません。資料がなければ通常の診断です。

任意の資料は、先頭 2 行が次の形式のときだけ、関係する公開 ID の推奨として比較します。

```text
# Display review v1
Prefer: display-day
```

双方の推奨が異なる場合は `guidanceDisagrees`。各 `steps[].references` に版、
宣言・資料・パスの各 SHA-256 を残し、推奨との一致／不一致、主張のない項目、
競合しないため維持する項目を区別します。資料は優先順位や許可を変えません。
原文・パスは表示せず、資料のない場合も区別します。`inputSha256` は標準入力の
全バイト、`declarationSha256` は `JSON.stringify({ manifest, patch })` の
UTF-8 に対する値で、公開物全体の真正性を証明する署名ではありません。

## 検証の境界

基準は公式 DSH `bb6cdc38` の [Web の表示行](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/bundle/web-app/cordis.patch.yml#L288-L290)。
この 1 行を再現した空のベースに、公式 npm の
[合成関数](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/boot/app-boot/src/profile.ts#L850-L865)、
[互換性判定](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/boot/app-boot/src/plugin-compatibility.ts#L76-L101)、
[表示設定スキーマ](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-theme/src/index.ts#L37-L46)
を使います。権限やコードを宣言できない狭い形式での静的検証です。

任意の拡張・依存グラフ、公開アーティファクト全体の照合、実際の隔離・権限検査、
インストール可能な修理プラグインの生成や標準レビュー・承認への引き渡しは未実装です。
