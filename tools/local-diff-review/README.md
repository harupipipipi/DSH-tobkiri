# ローカル差分の固定版レビュー

選んだ Git 作業ツリーの差分を、後から同じ内容で読み返せるように保存する CLI です。所見と検証結果は固定版ごとに記録します。元のファイルやインデックスを変更する機能、変更の適用・公開、テストコマンドの実行、外部サービスへの送信はありません。

## 使い方

Node.js 22.19 以降と Git を使います。追加の npm パッケージは不要です。リポジトリのルートから直接 `node tools/local-diff-review/cli.mjs --help` で試せます。下記は macOS / Linux 用のローカルインストール例です。インストール先はレビュー対象の外にしてください。

```sh
prefix=$(mktemp -d)
npm pack --offline --pack-destination "$prefix" ./tools/local-diff-review
npm install --offline --ignore-scripts --no-audit --no-fund --prefix "$prefix" "$prefix/dsh-local-diff-review-0.1.0.tgz"
review="$prefix/node_modules/.bin/dsh-local-review"
```

`repo` を自分のチェックアウトのルートに、`store` をその外にある専用の保管先に置き換えます。保管先の親ディレクトリは先に用意します。初回の `pin` で専用ディレクトリを作成します。

```sh
repo=/path/to/checkout
store="$HOME/.dsh-local-reviews"
id=$("$review" pin "$repo" "$store" --path src --exclude src/generated --untracked tests/new.test.js)
"$review" list "$repo" "$store"
"$review" show "$repo" "$store" "$id"
```

- `--path` を省略すると Git に表示される追跡済みの変更全体が対象です。ステージ済みは HEAD とインデックス、未ステージはインデックスと作業ファイルを比較します。同じパスの両方の変更を別々に表示します。リネームは削除と追加に分けます。
- 未追跡は `--untracked FILE` で明示した通常ファイルだけを別途追加し、新規ファイルの unified diff として表示します。`--exclude` は両方に優先します。これらのオプションは繰り返せます。値はルート相対のリテラルパス（区切りは `/`）です。絶対パス、親参照、`.git`、制御文字、`:`、バックスラッシュは使えません。
- `list` はこのチェックアウトの固定版 ID と保存時刻を列挙します。現在の状態との照合は `show` を開くたびに行います。`show … --file src/example.js` で一つのパスに絞れます。照合は常に元の選択範囲全体に対して行います。

### 所見と検証結果

`show` に表示された 64 桁の ID と `revision` を指定して、確認した版にだけ追記します。最初の記録は revision 0 に対して行い、追記ごとに番号が増えます。`--file` は省略可能です。検証は利用者が別途実施し、結果を `pass` / `fail` / `skipped` から選びます。次は記録の例です。

```sh
"$review" note "$repo" "$store" "$id" --revision 0 --finding "空入力のときの戻り値を確認する"
"$review" note "$repo" "$store" "$id" --revision 1 --check "結合テストは環境未準備" --result skipped
"$review" show "$repo" "$store" "$id"
```

同時に別の記録が入った場合は上書きせず停止します。`show` で新しい番号と内容を確認してください。検証文は文字列として保存するだけで、実行しません。端末の履歴やプロセス一覧に残り得るので、メモに秘密情報を入れないでください。

### 手元の HTML で読む

`show --html` は同じ固定内容と照合時点の状態を、目次付きの静的 HTML として標準出力に返します。以下のファイルをブラウザで開きます。スクリプト、サーバー、ネットワーク接続は不要です。HTML は自動更新しません。状態を再確認するには再び `show` を実行します。

```sh
umask 077
"$review" show "$repo" "$store" "$id" --html > "$store/$id-view.html"
```

## 照合の意味

固定版 ID はルートの実パス、HEAD、選択範囲、各変更のパス・種別・モード・オブジェクト ID、取得した差分や作業内容のハッシュを含むデータの SHA-256 です。保存時刻とメモは ID に含めません。同じ内容を再度固定してもメモは消えません。保存前に 2 回読み、結果が違えば止めます。ファイルシステム全体のロックや署名ではありません。

| 表示 | 意味 |
| --- | --- |
| MATCH | 選択範囲が固定版と一致。未選択のファイルまでは保証しません。 |
| STALE | HEAD または対象の差分が変化。表示する差分と記録は**以前の版**のものです。変更後は新しく `pin` してください。 |
| PARTIAL | 比較できた範囲は一致しましたが、除外・未取得があり、その内容の一致は保証できません。 |
| UNKNOWN | 現在の差分を取得できません。保存済みの内容だけを表示します。 |

STALE・UNKNOWN では追記できません。別のチェックアウトや、固定データと ID が一致しないファイルも拒否します。

## 対象と制限

- 信頼できるローカルチェックアウトで使います。保管先は対象ルート、Git の管理ディレクトリの外に置きます。Unix では所有者専用（ディレクトリ 0700、ファイル 0600）です。差分とメモは暗号化されません。`.env`、`.ssh`、`*.pem` 等の名前は除外しますが、任意のソースに含まれる秘密は検出できません。共有前に必ず内容を確認してください。
- ファイル内容は各 256 KiB、差分合計は 2 MiB まで。超過、バイナリ、リンク、除外、ファイルとディレクトリの入れ替わりで子と重なる差分、取得失敗には理由を表示します。変更が 100 件を超える場合は `--path` で絞ります。UTF-8 以外のファイル名は扱えません。
- 通常の Git 差分が対象です。サブモジュール、Git が差分に出さないファイルは対象外です。Git のグローバル・システム設定、外部 diff、textconv、遅延取得は使用しません。リポジトリに clean / process フィルターが設定されている場合は固定を中止します。
- [DSH のターン別レビュー](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-deliverables/README.md)とは別のローカル CLI です。デスクトップ画面には追加されません。将来の統合では、ホスト側で選択対象と保管先を検証し、固定版 ID・revision・照合結果と固定済みの差分だけを表示側へ渡します。記録の追記時はホストで再照合します。

テスト: `node --test tools/local-diff-review/review.test.mjs`。一時ディレクトリに作る合成 Git リポジトリだけを使用します。
