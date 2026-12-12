# 訂正からSkill草稿

自分で選んだ訂正を読み返し、次に使いたい手順だけを書き直します。
草稿は**無効のJSON**です。DSHの会話、評価、学習、フィードバックには登録しません。

## 草稿を作る

ローカルの DSH Web に追加する任意プラグインです。リポジトリ直下から、
使いたい Web プロファイルにだけ追加します。デスクトップには自動同梱されません。

```sh
dsh plugin --profile web add "link:$PWD/extensions/correction-drafts"
dsh web
```

1. 右サイドバーのガイドで「訂正からSkill草稿」を開きます。
2. 使いたい訂正だけ選び、「選択中の訂正を取り込む」を押します。直接貼り付けても構いません。
   残したくない箇所を除きます。例：「日付は月日だけでなく年も書いて」。
3. 由来に「週報の校正」、対象にローカルの Git ルートの絶対パス、名前に
   `weekly-report`、利用場面に「週報の日付チェック」と入力します。
   手順には自分で「各行の日付を YYYY-MM-DD に揃える」と書きます。
   訂正は手順に自動転記しません。
4. 「保存内容を確認」で原文・由来・対象を含むJSONと、後で有効にできる
   Skillの内容を見比べます。「編集に戻る」で修正、「取り消して欄を消す」で破棄できます。
5. 「無効のJSONを保存」で、ブラウザーが `<UUID>.correction-draft.json` の
   ダウンロードを開始します。保存の完了と場所はブラウザーで確認してください。
   **同期や共有をしない個人用フォルダー**を使い、Git・Skillの検索先には置きません。
   毎回別名なので、保存済みの草稿を開いて修正しても元のファイルは残ります。

空の画面で「保存済みの草稿を開く」から自分で選んだファイルだけを開けます。
保存しないままタブを閉じたり再読み込みすると、入力は消えます。保存後に欄を消しても
ダウンロード済みファイルは消えません。ブラウザーのダウンロード、ファイル選択、
`crypto.randomUUID` が使える信頼済みローカル環境が必要です。

## 確認してから使う・取り消す

Node.js 22.19 以降。例はリポジトリ直下から実行します。変数を実際のパスに置き換えます。
草稿の保存先と対象プロジェクトは、自分で管理し、他のプロセスと同時に変更しない
ローカルフォルダーを使ってください。対象は自分のホームではなく、
`.git` と `.dsh/skills/` がある専用のプロジェクトルートです。
`.dsh/skills/` がなければ使うプロジェクトだけに作成してください。
リンク経由の場所やハードリンクを作れないファイルシステムは使えません。

```sh
tool=extensions/correction-drafts/manage.mjs
draft=/path/to/private/00000000-0000-4000-8000-000000000000.correction-draft.json
project=/path/to/project
node "$tool" review "$draft"
node "$tool" enable "$draft" --project "$project"
```

`review` は表示のみです。`enable` は**草稿と同じプロジェクト**を別途指定し、
表示された内容・保存先と指示文の安全性を確認してから、例なら
`enable tobkiri-fix-weekly-report` と入力した場合だけ
`.dsh/skills/tobkiri-fix-weekly-report.md` を新規作成します。
同名のファイルやディレクトリは置き換えません。原文・由来・パスは転記しません。
草稿は無効のままです。どの変更操作も空のまま Enter で取り消せます。

標準構成のDSHで対象プロジェクトを開き、`/tobkiri-fix-weekly-report` を
単独の語として利用者のメッセージに含めると、手順がモデルに渡ります。
引用中でもこの表記は呼び出しになり得ます。自動選択は許可しません。
別の検索先に同じ名前があると優先順位が変わるため固有名を使います。
検索先を他のプロジェクトやユーザー全体と共有しないでください。

```sh
node "$tool" disable "$draft" --project "$project"
node "$tool" delete "$draft"
```

- `disable` は同じ草稿から生成した内容と一致するSkillだけを取り除きます。
  編集済みのSkillは消しません。すでに使った会話の履歴は変わりません。
- `delete` は選択した草稿だけを削除します。有効化済みなら先に
  `disable` してください。以前の草稿や別のコピーは個別に削除してください。
- 草稿・Skill・ターミナルの確認表示は平文です。秘密情報の一部は拒否しますが、
  自動で完全には検出できません。保存前に原文・由来から必ず除いてください。
  プロジェクトのSkillはGitで共有され得ます。公開範囲を確認してください。

## 仕様とテスト

[移行要件 #71](https://github.com/harupipipipi/DSH-tobkiri/issues/71)。
公式 DSH `bb6cdc38` の[ローカル検索先と形式](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/skill/skill-filesystem/README.md#skill-format)、
[利用者による呼び出し](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/skill/tool-skill/src/index.ts#L451-L479)を利用します。
有効化後も `disable-model-invocation: true`、`user-invocable: true` です。
公式のメッセージ評価サービスや会話履歴は読み書きしません。

```sh
node --test extensions/correction-drafts/test/drafts.test.mjs
```

追加依存なし。テストでは模擬のWeb画面と一時プロジェクトを使い、モデルを実行しません。
