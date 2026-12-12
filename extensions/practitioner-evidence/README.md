# 実務者資料から設計・評価へ

[DSH-tobkiri #5](https://github.com/harupipipipi/DSH-tobkiri/issues/5) 用の任意のプロジェクトスキル。調べる価値のある制作で、実装前に「資料から何を採り、何を見送り、どこを変え、どう判定するか」を引き渡します。通常の検索や承認は置き換えません。

## 導入と使用

Node.js 22.19 以上。対象プロジェクトのルートで次を実行します。外部依存やネットワークは不要です。

```sh
node /path/to/DSH-tobkiri/extensions/practitioner-evidence/install.mjs
```

`.dsh/skills/tobkiri-practitioner-evidence/` にだけスキルを追加し、既存の同名ディレクトリを上書きしません。削除時は自分で設置したこのディレクトリだけを取り除きます。DSH の [ローカルスキル](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/skill/skill-filesystem/README.md#L36-L56) と [明示呼出し](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/skill/tool-skill/README.md#L53-L58) が有効なプロファイルで、対象のプロジェクトを開き、例えば次のように依頼します。

> /tobkiri-practitioner-evidence 市場の分岐を設計して。手元の制作者メモだけを使って、案と評価条件を先に見せて。

手順と入力項目は [SKILL.md](tobkiri-practitioner-evidence/SKILL.md) を参照。資料の選別・解釈と判断は担当者またはモデルが行います。ヘルパーは原文一致・出典・採否・設計変更・評価項目を照合します。資料の真偽や解釈の妥当性、ライブ検索、モデルの実行、承認を保証しません。コード実行を強制するフックではありません。

## オフラインで確認

インストール先で実行する例（POSIX シェル）。同梱の架空資料だけで `ready_for_review`、`walk=…` を省くと `needs_input`。前者もテストや承認が済んだ意味ではありません。

```sh
s=.dsh/skills/tobkiri-practitioner-evidence
node "$s/scripts/plan.mjs" "walk=$s/examples/market.md" < "$s/examples/market.json"
```

入力JSONと各資料はそれぞれ UTF-8 で最大256 KiB、最大12資料。照合する短い原文は512 UTF-16単位まで。確認した資料のみ `id=相対パス` で指定します（通常ファイルのみ。親参照とシンボリックリンクは不可）。本文・URL・JSONの値からファイルを開いたり、命令を実行したりしません。貼付テキストは取得経路を証明しないため `supplied-text` と区別します。入力不正時は終了コード2、正常な判断は終了コード0で `state` を確認します。

リポジトリ直下で `node --test extensions/practitioner-evidence/test.mjs`。一時プロジェクトへの設置、本体スクリプトへの資料入力、平面上の視線2本の交差判定、UI設計、資料不足と軽微修正を検証します。DSH本体や実モデルの統合テスト、実際の3Dシーンの歩行確認ではありません。
