# 選んだ作業レシピをローカルSkillにする

[DSH-tobkiri #93](https://github.com/harupipipipi/DSH-tobkiri/issues/93) の作業用テンプレートです。23件の中から必要なものだけを選びます。それぞれ、必要入力・進め方・合成の入出力例・確認表・実行しない範囲・参照元を持ちます。資料の中身やアクセス権をアプリから取り出す機能はありません。

## 1. 内容を確認する

Node.js 22.19 以降。リポジトリのルートから実行します。追加パッケージは不要です。

```sh
chooser=extensions/local-skill-recipes/recipes.mjs
node "$chooser" list
node "$chooser" preview tobkiri-meeting-actions
```

`list` は名前と説明だけ、`preview` は指定した1件の本文と合成例だけを表示します。どちらもファイルを書きません。

## 2. 選んだ1件を配置する

先に、利用するローカルプロジェクトのルート直下に `.dsh/skills` フォルダーを用意してください。次の例ではその絶対パスを指定します。試すだけなら代わりに、DSH が監視していない空のフォルダーを指定できます。

```sh
root=/absolute/path/to/project/.dsh/skills
node "$chooser" preview tobkiri-meeting-actions --root "$root"
node "$chooser" create tobkiri-meeting-actions --root "$root"
```

作成するのは次の2ファイルだけです。実行用スクリプトや設定はコピーしません。

```text
tobkiri-meeting-actions/
  SKILL.md
  references/example.json
```

- 保存先は自分が管理する既存の通常ディレクトリに限ります。シンボリックリンクを含む場合は実体の絶対パスを指定してください。同名のディレクトリ・ファイル・単体Skill（同名の `.md`）は上書きしません。
- このツールは既存の他のSkill本文を読まず、別名フォルダーや別の登録先で宣言された同名Skillまでは調べません。別プロセスが作成先を入れ替える環境では使わないでください。書き込み途中の本文を公開しないため、ファイルのハードリンクに対応するローカル保存先が必要です。
- 他のレシピも必要なら名前を変えて一つずつ追加します。元の `recipes/` 全体をDSHの検索先に入れると全件が候補になるので避けてください。不要になったら、作成したSkillフォルダーだけを確認のうえ取り外します。

## 3. DSHで使う

[標準のローカルSkill](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/skill/skill-filesystem/README.md#L36-L56)と[明示呼び出し](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/skill/tool-skill/README.md#L53-L58)が有効なプロファイルで対象プロジェクトを開きます。カタログには名前と説明が載り、本文は選んだときに読み込まれます。

> /tobkiri-meeting-actions 次の合成メモを班内用に整理して。L1「青案で合意」L2「係Aが見本を作る」。期限は補わず、送信はしないで。

期待するのは「決定：青案（L1）」「担当：係A、作業：見本作成、期限：未定（L2）」の区別です。期限や配布許可は捏造しません。

一覧・プレビュー・配置にはモデルもネットワークも不要です。DSHに依頼する場合は通常のモデル・履歴・承認設定が適用されるため、私的な原文や認証情報を入力しないでください。レシピはOffice・検索・メモリ・送信に必要な引き渡し事項をまとめます。既存の実行手段や許可がなければ「未実行」と理由を示します。指示書は権限を付与したり、実行時の安全確認を代替したりしません。

## 対応表

出典番号は移行元 `harupipipipi/tobkiri` の提案です。各本文から元PRに直接移動できます。旧パックの実行機能や保存形式を再現するものではありません。

| 用途 | 選択名 | 元PR |
|---|---|---|
| [会議の決定と宿題](recipes/tobkiri-meeting-actions/SKILL.md) | `tobkiri-meeting-actions` | #204 |
| [記録から手順書へ](recipes/tobkiri-sop-extraction/SKILL.md) | `tobkiri-sop-extraction` | #206 |
| [主張と証拠の台帳](recipes/tobkiri-evidence-ledger/SKILL.md) | `tobkiri-evidence-ledger` | #214、#169、#365 |
| [訳語と表記の確認](recipes/tobkiri-translation-qa/SKILL.md) | `tobkiri-translation-qa` | #207 |
| [顧客調査の整理](recipes/tobkiri-customer-research/SKILL.md) | `tobkiri-customer-research` | #208 |
| [ノートから復習計画へ](recipes/tobkiri-study-plan/SKILL.md) | `tobkiri-study-plan` | #209 |
| [比較実験の設計](recipes/tobkiri-experiment-design/SKILL.md) | `tobkiri-experiment-design` | #210 |
| [指示文の試験表](recipes/tobkiri-prompt-check/SKILL.md) | `tobkiri-prompt-check` | #205 |
| [問い合わせと業務承認](recipes/tobkiri-support-handoff/SKILL.md) | `tobkiri-support-handoff` | #202、#215、#182 |
| [担当交代の引き継ぎ](recipes/tobkiri-agent-handoff/SKILL.md) | `tobkiri-agent-handoff` | #165、#212、#220 |
| [変更とPRのレビュー表](recipes/tobkiri-patch-review/SKILL.md) | `tobkiri-patch-review` | #163、#191、#219 |
| [集計の再現手順](recipes/tobkiri-analysis-replay/SKILL.md) | `tobkiri-analysis-replay` | #170 |
| [文書・表・スライドの制作指示](recipes/tobkiri-artifact-brief/SKILL.md) | `tobkiri-artifact-brief` | #164、#218、#213 |
| [認証画面と送信前の確認](recipes/tobkiri-form-review/SKILL.md) | `tobkiri-form-review` | #173、#193、#217 |
| [ページ引用と赤入れ案](recipes/tobkiri-document-redline/SKILL.md) | `tobkiri-document-redline` | #194 |
| [素材台帳と端末の境界](recipes/tobkiri-media-boundaries/SKILL.md) | `tobkiri-media-boundaries` | #174、#177 |
| [通話・音声メモの確認票](recipes/tobkiri-voice-handoff/SKILL.md) | `tobkiri-voice-handoff` | #184、#211 |
| [MCPと接続先の確認](recipes/tobkiri-connector-check/SKILL.md) | `tobkiri-connector-check` | #166、#179 |
| [APIの模擬試験表](recipes/tobkiri-api-mock/SKILL.md) | `tobkiri-api-mock` | #192 |
| [権限と実行環境のレビュー](recipes/tobkiri-security-gates/SKILL.md) | `tobkiri-security-gates` | #172、#183 |
| [リリース判定と障害記録](recipes/tobkiri-release-incident/SKILL.md) | `tobkiri-release-incident` | #171、#185 |
| [拡張の組合せと導入確認](recipes/tobkiri-bundle-trust/SKILL.md) | `tobkiri-bundle-trust` | #180、#186 |
| [画面部品の受け入れ確認](recipes/tobkiri-design-acceptance/SKILL.md) | `tobkiri-design-acceptance` | #181 |

プロンプトの版編集は移行先 #38、永続的な実行再開は #2・#16、Office描画は既存の機能に委ねます。実際の電話・端末操作・ブラウザー再生・自動送信・サイト公開は含みません。

## オフライン検証

```sh
node extensions/local-skill-recipes/recipes.mjs check
node --test extensions/local-skill-recipes/test/recipes.test.mjs
```

`check` は同梱のテンプレートだけを対象に、名前・説明、確認項目、参照先、記入欄と合成例の整合、未実行の明示を点検します。上のテストは一時フォルダーで配置と競合も確認します。外部サービスの疎通やモデルによる回答の品質を検証するものではありません。
