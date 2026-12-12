# Flow 編集（DSH Web・任意導入）

[Issue #4](https://github.com/harupipipipi/DSH-tobkiri/issues/4) のうち、宣言の読込・編集・検証・版保存を扱うローカル専用パネルです。**実行機能はありません。** 「変更後」は検証済みの接続図であり、実行結果ではありません。既存の会話、Workflow、起動画面、権限設定には変更を加えません。

## 試す

Node.js 24 と DSH 0.3.0-rc.1 のローカル Web プロファイルを想定します。このディレクトリから、導入するプロファイル名を確認して実行します。

```sh
npm ci --ignore-scripts
npm run build
npm test
dsh plugin --profile web add "file:$PWD"
dsh --profile web --host 127.0.0.1
```

1. 所有者として Web サイドバーの「Flow 編集」を開きます。最初の「見出しの長さ」は未保存のひな形です。「宣言 JSON を編集・読み込み」に定義を貼り付けても始められます。
2. 「元の定義」で `lead` の設定値、`combine` の接続元の順序や区切りを変更し「設定を反映」。入力中は「版を保存」を押せません。検証に失敗した場合は修正するか「入力を取り消す」を使います。
3. `clean` の役割 `normalize` に「前に挿入／小文字に変換／10」を追加し、「元の定義」に戻って「置換／大文字に変換／20」を追加します。`adjust` の役割 `padding` では「削除／30」を追加できます。「元の定義」と「変更後」を見比べて、必要なら「変更を外す」で戻せます。
4. 「版を保存」後、アプリを再起動し、一覧から「最新版を開く」。過去の版は「保存した版と変更履歴」で読取専用表示します。旧版を見るだけでは編集中の値を変更しません。

別の定義にするには「ひな形を開く」から JSON の `id` を未使用のものに変えます。保存済み定義の ID は変更できません。**未保存の編集は画面を離れると失われます。** 取り外しは `dsh plugin --profile web remove tobkiri-flow-studio` と再起動です。保存済みの版は削除しません。

## 独自データ形式 `tobkiri.flow/1`

最小例です。複数入力・変更点を含む完全な例は [src/example.js](src/example.js) にあります。

```json
{
  "format": "tobkiri.flow/1", "id": "example", "title": "見出し", "implements": "title",
  "nodes": [
    { "id": "intro", "kind": "text", "value": "  Chapter  " },
    { "id": "clean", "kind": "trim", "role": "normalize", "allow": ["before", "replace"] },
    { "id": "display", "kind": "showText" }
  ],
  "edges": [{"from":"intro","to":"clean"}, {"from":"clean","to":"display"}],
  "changes": {"for":"title","actions":[
    {"id":"caps","role":"normalize","op":"replace","order":10,"kind":"upper"}
  ]}
}
```

- ID・役割・契約名は英小文字で始まる英小文字、数字、ハイフンの1～32文字です。ノードは配列位置ではなく ID で参照します。グラフ編集で ID を採番し直しません。JSON の入力途中で解析に失敗したら最後に検証できたグラフを残し、保存を止めます。
- 入力元は `text`（文字、数字、一部の記号・空白で最大64 UTF-16単位）または `number`（整数 ±9999）。文字操作は `trim/upper/lower` と `join`（`separator` は `space/line/none`）、数値操作は `double/increment/sum`、型変換は `length`（文字→数値）。最後は `showText` か `showNumber` の1つです。
- 省略した出力・入力名は `output: "out"`、`input: "in"` に補ってから検証。通常入力は1本、`join/sum` は異なる2～4本で `edges` の順序を保持します。未知の設定・型違い・参照切れ・重複・閉路・未接続は拒否します。
- `implements` と `changes.for` が一致し、固定の同型単項操作（`trim/upper/lower`、`double/increment`）に一意な `role` と許可された `allow` がある場合だけ変更できます。省略時は許可なし。変更は `order`（1～9999、重複不可）の昇順でコピーに適用し、毎回検証します。挿入は変更自身の ID、置換は元の ID を採用。削除は入力元と出力先をつなぎ直します。削除後の再変更、同じ役割への複数の置換・削除、互換性のない変更はセット全体を拒否します。
- 1件16 KiB、元16ノード・変更後24ノード・48接続・12変更まで。JSON での新規作成・構成変更に対応し、他製品の YAML、任意 JS、外部 Pack、コマンド、Agent や URL の処理機能は持ちません。

## 保存と境界

同一オリジン・ループバック・認証済み owner の POST だけを受けます。Host でも同じ検証を行い、現在の DSH プロファイル配下の `.tobkiri-flow-studio/versions.sqlite` に保存します。会話単位ではありません。プロファイル内で共有される平文のため、機密値は入力しないでください。ブラウザからファイルパスやプロファイルは指定できません。

DB 識別子・現在版・全体 SHA-256 が一致する場合だけトランザクションで追記します。競合時は未保存の JSON を手元に控え、最新版を開いて変更をやり直します。同一の正規化済み定義は再保存しても版を増やしません。上限は16定義・各40版。上限時に古い版を削除しません。履歴には定義と変更セットの SHA-256 の先頭12桁、選択した版には全体 SHA-256 と JSON を表示します。これは保存内容の識別用であり、署名や実行証跡ではありません。

## 検証と残る範囲

```sh
npm run build
npm test
DSH_MODULES=/absolute/path/to/node_modules CHROMIUM=/absolute/path/to/chromium npm run test:web
```

`DSH_MODULES` は公式 `@deepseek-ai/dsh` 0.3.0-rc.1 と Web 依存が展開されたテスト用ディレクトリです。Web 試験は使い捨て HOME・空の合成セッションで配布対象のファイルだけを配置し、公式 CLI を別ポートで再起動します。テスト対象は実 Web での編集・保存・競合・再読込・履歴、幅390px、セッション記録と外部接続試行の確認です。実アカウント、プロバイダー、標準 Workflow 実行、Desktop、プラグインのオンライン導入は試験しません。

公式 `bb6cdc38` の [CLI](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/apps/cli/src/args.ts#L156-L211) はプロファイル起動とプラグイン管理を提供しますが、[Workflow の開始契約](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/workflow/workflow/src/runtime-types.ts#L15-L34) は JS 本文と実在する親 Agent を要求します。[標準の実行表示](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-workflow-run/README.md#L85-L96) はエンジンの直接呼出しを記録しません。本拡張は JS を生成・実行しません。承認済みの実行への接続と、実行 ID に定義版・変更セットを結び付ける部分は未対応です。
