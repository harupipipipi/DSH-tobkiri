# ローカル評価の実行と失敗ケースの再現

リポジトリのルートで Node.js 22.19.0 以降を使う。依存パッケージのインストール、API キー、DSH の起動は不要。次の例は macOS / Linux のシェル用。

```sh
mkdir -p target
node scripts/local-eval/run.mjs > target/local-eval.json
node scripts/local-eval/run.mjs --failed-only < target/local-eval.json > target/local-eval-replay.json
```

標準出力は JSON のみ。入力と出力は必ず別ファイルにする。終了コードは失敗なしが `0`、評価ケースの失敗が `1`、入力不正・版違いが `2`。失敗がなくても再実行は可能で、その場合は**全件未実行**となる。元の合格を再確認したわけではない。

## 一件だけ失敗する例

```sh
node scripts/local-eval/run.mjs --demo > target/local-eval-demo.json
node scripts/local-eval/run.mjs --failed-only < target/local-eval-demo.json > target/local-eval-demo-replay.json
```

この二つは意図的に終了コード `1` になる。`--demo` は `install-links` の入力だけを `<head>` のない HTML に替える。実装はこの場合リンクを挿入しないため、通常と同じ判定基準で不一致になる。製品の不具合を示したものではない。

| 実行 | passed | failed | not_run | failedCaseIds |
| --- | ---: | ---: | ---: | --- |
| 通常 | 3 | 0 | 0 | `[]` |
| デモ | 2 | 1 | 0 | `["install-links"]` |
| デモの失敗だけ再実行 | 0 | 1 | 2 | `["install-links"]` |

## 何を採点しているか

[固定レシピ](../scripts/local-eval/recipe.json)の合成入力を使い、[既存テスト](../plugin/test/index.test.mjs)と同じ[プラグインの公開関数・定数](../plugin/lib/index.js)だけをプロセス内で調べる。

- `normalize-viewport`：メタタグの置換後、周囲を含む HTML 全体が期待値と一致するか。
- `host-transport`：公開する設定オブジェクトが、余分なフィールドも含めず期待する構造と一致するか。
- `install-links`：マニフェストとアイコンのリンクがそれぞれ一度だけ現れるか。リンク先を開いたり、返された HTML のスクリプトを実行したりしない。

`results` の各行には課題 ID と版、実行方法、評価器と版、判定と理由を記録する。`evidenceRef` の `#` 以降はレシピ内の JSON Pointer。該当行の `inputField` が指す入力と `expected` が判定根拠になる。`operation-error` は評価中の例外、`not-selected` は前回の失敗に含まれず未実行だったことを示す。

`--failed-only` は保存済みレポートを標準入力から読み、結果・失敗 ID・集計・チェックサムを照合する。レシピ、評価スクリプト、対象のプラグインソース、Node.js の版、通常／デモの別を SHA-256 で固定する。条件が違えば実行せずに終了する。変更後の確認は、新しい全件実行から始める。チェックサムは署名ではなく、作成者の証明には使えない。

## 範囲と拡張

`scope: offline-synthetic`、`device: false`、`liveApi: false` は、実機・ブラウザー表示・ライブ API・モデル性能を評価しないことを表す。セッション、認証情報、個人のプロファイルは読み取らない。レポートには生の入出力、環境変数、例外本文を収録しない。

追加時は公開可能な一意の ID と合成データのみを使い、課題・評価器の変更時には対応する版を上げる。レシピは最大 64 件。実行方法と評価器は [固定の組み合わせ](../scripts/local-eval/run.mjs)に限る。外部ファイル、コマンド、動的なコード、ホスト機能を指定する欄はない。テストは `node --test scripts/local-eval/run.test.mjs` で実行する。
