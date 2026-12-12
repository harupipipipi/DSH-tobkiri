# 最小プラグインを作る CLI プロファイル

DSH の[アプリ用コマンドライン](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/boot/cmdline/src/index.ts#L10-L54)を使う、生成専用の `tobkiri-scaffold` です。DSH 本体に `dsh init` を追加するものではありません。`dsh plugin`（pnpm への転送）や既存の Web プロファイルも使いません。

## 1. 空のディレクトリに生成する

インストール済みの `@deepseek-ai/dsh@0.3.0-rc.1` とその対応 Node.js を使用します。以下はこのリポジトリのルートからの POSIX シェルの例です。最初の 3 行で、通常の DSH の設定やホーム共通のパッチが入らない一時ホームに専用プロファイルを用意します。

```sh
sandbox=$(mktemp -d) &&
  mkdir "$sandbox/profiles" &&
  cp -R extensions/plugin-scaffold/profile "$sandbox/profiles/tobkiri-scaffold" &&
  mkdir demo &&
  DSH_HOME="$sandbox" DSH_TELEMETRY_DISABLED=true dsh --profile tobkiri-scaffold create --name my-plugin --out demo
```

同じ一時ホームを使い、別の空の出力先に繰り返し生成できます。設定の切り替えはコマンド単位です。ランチャーは起動時に一時ホーム内のプロファイルの [`cordis.yml` を書き直す](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/apps/cli/src/profile-boot.ts#L177-L198)ため、既存のホームに重ねないでください。

- 引数は上記の順で必須。名前と出力先は 1〜63 字、先頭は英小文字、続きは英小文字・数字、区切りに単独の `-` を使えます。予約デバイス名は不可。パッケージ名には Node 組み込み名、`dsh`、`tobkiri-scaffold` も使えません。
- 出力先は作業ディレクトリ直下の既存の空ディレクトリ 1 つです。`./demo`、絶対パス、リンク、隠しファイルを含む既存の中身、未作成の出力先は拒否します。上書きオプションはありません。
- 終了コード：生成成功・`--help` は 0、出力先や書き込みの失敗は 1、引数の誤りは 2。ファイルは全て排他作成し、他のプロセスが作った可能性のあるファイルは削除しません。処理途中の競合・容量不足・中断では空ファイルなどが残り得ます。中身を確認してから別の空ディレクトリでやり直してください。

生成するのは `package.json`（非公開、依存・スクリプトなし）、`index.js`（`name` と `apply`）、`cordis.yml`（JSON 記法の YAML）の 3 ファイルです。名前と物理的な出力先が同じなら内容も同じです。[公式の開発手順](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/docs/user/develop/basic/index.md#L32-L64)に合わせ、パッチは `index.js` の**絶対パス**を含みます。ローカル専用です。移動時はパスを見直し、他人に渡す前にローカルのパスを取り除いてください。

生成時にはプラグインを読み込まず、インストール・有効化・送信・公開もしません。

## 2. 任意：生成物を確認してから別途読み込む

上のシェルで、作ったファイルを確認した後だけ実行してください。次はサーバーやモデルのない空の確認用プロファイルで、今回のパッチだけを読み込みます。ターミナルに `[my-plugin] plugin loaded!` と表示して終了します。

```sh
test -n "$sandbox" &&
  mkdir "$sandbox/profiles/preview" &&
  printf '%s\n' '{"name":"dsh-profile-preview","private":true,"dependencies":{},"dsh":{"profile":{"bundles":[]}}}' > "$sandbox/profiles/preview/package.json" &&
  DSH_HOME="$sandbox" DSH_TELEMETRY_DISABLED=true dsh --profile preview --patch ./demo/cordis.yml
```

Web 開発では同じパッチを `dsh web --patch ./demo/cordis.yml` に渡せます。これは通常の Web サーバーや設定済みのサービスも起動する別操作です。確認だけなら上の空のプロファイルで十分です。

## テスト

`extensions/plugin-scaffold` から実行します。実ランチャーの試験は、事前に用意した隔離済み npm prefix（配下に `node_modules/@deepseek-ai/dsh`）が必要です。テスト自体はインストールしません。

```sh
node --test test/scaffold.test.mjs
DSH_RUNTIME=/path/to/test-prefix node test/runtime.mjs
```

2 番目は実際の DSH CLI で生成・エラー・2 プロセス競合・空の確認用プロファイルと Web の別起動を検証します。Web は通信・サーバー・モデル関連の行をテスト用パッチで外し、読み込みのログと起動完了を確認します。通常の Web サーバーや画面操作、実ユーザー環境での検証ではありません。
