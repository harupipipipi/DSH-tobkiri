# Profile の配布用定義（CLI）

DSH のプロファイルから**選択したバンドルの並びと、移行先で同じ版を照合するための情報だけ**を取り出します。配布するのは JSON 1枚です。プロファイル名もコピーせず、取り込み先に新規名を指定します。

[公式の診断出力](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/apps/cli/src/dump-config.ts#L23-L42)とは異なり、設定の重ね合わせも `!!js` の評価もしません。上限は設定 **0 件**。アカウント、資格情報、署名鍵、承認、履歴、ログ、ホームやプロジェクトのパスは移行しません。ニーズと制限は [#56](https://github.com/harupipipipi/DSH-tobkiri/issues/56) を参照してください。

## 対象

- Node.js 22.19 以降。外部ライブラリ不要。両端に信頼できる `@deepseek-ai/dsh@0.3.0-rc.1` の **実ファイルのあるフラットな npm インストール** が必要です。CLI はパッケージを取得・実行しません。
- 任意名の Profile のうち、[公式の6構成](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/util/official-bundles/src/bundles.ts#L10-L29)（web・acp・headless・sdk・sdk-preset・sdk-minimal）または base 単体の並びだけに対応します。追加の npm 依存、順序の違い、未知のバンドルや版は除外して続行せず、停止します。
- 入力元の `package.json` から `dsh.profile.bundles` と追加依存の有無だけを判定します。名前・スクリプト・他の設定は出力しません。プロファイルやホームのパッチは読みません。**個別の設定や無効化パッチに頼っていた場合、同じ振る舞いにはなりません。** 新しい環境で必要な制限を設定し、承認を取り直してから利用してください。
- 自分で管理するローカルの絶対パスを指定してください。リンクや同時変更のない、ハードリンクを作成できる場所を使います。既存プロファイルへの適用・上書きには対応しません。

## 使い方

リポジトリ直下から実行します。例のパスは実際のものに置き換えてください。`runtime` は `node_modules/@deepseek-ai/dsh` を含むプレフィックスです。環境変数からプロファイルを自動探索しません。

```sh
tool=tools/profile-capsule/cli.mjs
runtime=/local/trusted-prefix
node "$tool" export "$runtime" /local/source/profiles/my-web /local/out/web.json
```

`web.json` だけを移行先に渡します。以下では、書き込み可能な **既存の空の profiles フォルダー** に、未使用名 `review-web` を指定します。末尾の比較元は省略可能です。指定した場合も読み取り専用です。

```sh
tool=tools/profile-capsule/cli.mjs
runtime=/other/trusted-prefix
input=/other/in/web.json
target=/other/staging/profiles/review-web
before=/other/existing/profiles/baseline
node "$tool" preview "$runtime" "$input" "$target" "$before"
node "$tool" import  "$runtime" "$input" "$target" "$before"
node "$tool" verify  "$runtime" "$target"
```

1. `preview` はローカルのファイルと照合し、導入版、バンドル順、比較元との差分を表示するだけです。配布ファイル内の各依存 ID とハッシュも確認できます。
2. `import` は同じ確認画面を示します。**Enter だけで取り消せます。** 表示された確認文を正確に入力した場合だけ、配布定義・比較元の選択・パッケージ・出力先を再検査し、新しいディレクトリに照合用 `profile.capsule.json` と公式形式の `package.json` を作ります。元のプロファイルを削除・変更しません。インストール、選択の切り替えや起動も行いません。
3. `verify` は照合用定義、作成時のマニフェスト全体、指定プレフィックスを再照合します。**DSH 本体はこのロックを自動検査しません。** 実際に使う DSH と同一のプレフィックスで、使う直前にも実行してください。後で加えたパッチやホーム設定の安全性は判定しません。

## 照合範囲

配布形式 `tobkiri-profile/1` では、発行元の npm スコープと共通版、ランタイム ID、バンドル ID の順序、各対象パッケージの ID・SHA-256 だけを許可します。未知の項目、重複、欠落、ハッシュの変更、整形し直した JSON も拒否します。やり直すときは手で編集せず、元の環境から書き出し直してください。

`release-0.3.0-rc.1.json` は [公式リリース](https://github.com/deepseek-ai/deepseek-harness/commit/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87) に対応する npm 配布物から固定したローカル許可リストです。照合対象はランチャー本体、app-boot、official-bundles、選択したバンドルとその通常の依存をたどった `@deepseek-ai/dsh-*` パッケージです。ランチャーが他のアプリ向けに同梱する未選択バンドル、外部ライブラリ、任意・peer 依存や OS 全体の再現保証ではありません。発行元はスコープの一致であり、署名者の検証ではありません。受け取った JSON でこのリストを拡張することはできません。

各行の2つの値は、パッケージ内の全通常ファイルについて (1) 区切りを `/` にした相対名の昇順配列、(2) 同じ順序の `[相対名, ファイルの生バイトのSHA-256小文字hex]` の配列を、それぞれ `JSON.stringify` した UTF-8 バイトの SHA-256 です。ファイル集合を先に照合します。配布用 JSON に個別ファイル名は含めません。

## テスト

```sh
node --test tools/profile-capsule/test/profile.test.mjs
DSH_TEST_RUNTIME=/local/trusted-prefix node --test tools/profile-capsule/test/profile.test.mjs
```

前者は導入物不要。後者は指定した**信頼済みの公式ランタイム**からテスト専用の別環境に照合対象をコピーし、全対応構成の照合と、合成 Web プロファイルの取り込み・拒否・取消・確認中の改変・公式 `loadProfile` の読み戻しを確認します。ランタイムを指定しない場合、この2件はスキップされます。
