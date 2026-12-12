# 許可された文書だけを検索するローカル索引

ホスト向けの任意の [DSH バンドル](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/docs/user/develop/basic/publish.md) です。登録した相対ファイル名だけを対象にし、ディレクトリ走査・外部通信・コマンド実行は行いません。会話履歴の索引や既存の grep を変更せず、埋め込みモデルも使いません。

**対応範囲**: Linux のローカルファイルシステム、`/proc/self/fd`、Node.js 24 以降、SQLite FTS5 が必要です。ルートと各パス要素をファイル記述子基準で開き、リンクをたどらないための制約です。他 OS の読み取りやデスクトップの許可画面は未実装です。ネットワークマウント、共有ディレクトリ、複数プロセスからの同時利用は対象外です。

## ホスト側の接続

DSH 0.3.0-rc.1 の例: リポジトリ直下で `dsh plugin --profile demo add ./extensions/workspace-text-index`。利用プラグインで `export const inject = ['tobkiriWorkspaceTextIndex']` を宣言します。プラグインを有効にしただけではファイルを開きません。

```js
// approved は信頼済みのホストが現在の利用者の選択から発行したもの。
// モデルに設定、承認コールバック、選択ハンドルを渡さない。
const index = ctx.tobkiriWorkspaceTextIndex.select({
  profileId: approved.profileId,
  workspace: approved.absoluteWorkspace,
  storage: privateIndexDirectory,
  files: approved.relativeFiles,       // 例: ['manual/start.md', 'notes.txt']
  exclude: ['manual/archive'],         // ファイル名またはディレクトリ単位。glob ではない
  authorize: grant => approvals.isCurrent(grant),
})
try {
  const receipt = await index.refresh()
  const page = index.search('出発時刻', { path: 'manual', kind: 'md', limit: 5 })
  const original = page.hits.length ? index.source(page.hits[0]) : null
  return { receipt, page, original }
} finally {
  index.close()
}
```

- `authorize` は登録時・更新中・検索時・原文確認時に、現在の Profile、Workspace、許可ファイル集合を同期的に再確認し、許可時だけ `true` を返します。引数は読み取り専用の `{ profileId, workspace, files, policy }`。拒否・例外でそのハンドルは失効します。許可を縮小したら旧ハンドルを閉じて再選択し、`refresh()` で不要な行を削除してください。失効しても既存の所有者ハンドルから `remove()` は実行できます。
- `storage` は Workspace と重ならない、所有者だけがアクセスできる既存の専用ディレクトリ（0700）です。Profile ID と Workspace 絶対パスのハッシュ別に、原文を含む平文の派生 DB と所有記録（0600）を置きます。権限変更は既存のディスク内容を自動消去しません。`close()` は永続データを残し、`remove()` はハンドルを閉じて所有記録と一致する DB および記録だけを削除し、`removed` と所有 ID または失敗理由を返します。原本は削除しません。物理媒体やバックアップからの完全消去を保証する操作ではありません。
- `refresh()` は明示的な増分同期です。変更検出にデバイス・inode・サイズ・mtime/ctime のナノ秒値を使い、不変ファイルの本文を再読せず、差分をまとめて反映します。`added / updated / removed / unchanged / skipped` で確認できます。起動時や変更通知時はホストから再度呼び出してください。
- UTF-8 の md、markdown、txt、rst のみ。隠し項目、資格情報を示す名前、依存・ビルド用ディレクトリ、リンク、バイナリ、認証情報らしい代入などは除きます。秘密検出は補助であり、機密文書を安全と判定する機能ではありません。許可リストには索引化してよい文書だけを含めてください。ファイルと除外規則は各 1,024 件まで、1 文書 256 KiB・8,192 行まで、全体 16 MiB・100,000 行までです。

## 検索の読み方

- 行ごとに大文字小文字を区別したリテラル部分一致。3 文字以上は FTS5 trigram、1～2 文字は SQLite の部分一致検索です。プレビューは最大 360 UTF-16 コード単位。行番号は 1 始まりで、`source(hit)` は対象ファイルを開き直し、SHA-256 が一致する場合だけ現在の該当行を返します。
- `path` は相対パス一致または配下、`kind` は小文字の拡張子、`fromMs / toMs` は更新日時の Unix ミリ秒（両端を含む）です。フィルタ適用後にパス・行順で返します。`limit` は 1～100（既定 20）。続きは同じ条件で `cursor: page.next` を渡します。`STALE_CURSOR` は先頭からやり直してください。
- `status()` と検索結果の `state` で状態を区別します。`ready` は選択範囲の確認済み、`stale` は変更あり、`partial` は未確認あり。古い本文は返しません。`excluded` はルールで除外した件数、`unverified` は未確認件数。`complete` は全対象が確認済みで、続きもないときだけ真です。
- `disabled`（`enabled: false`）、`unindexed`、`building`、`unavailable`、`corrupt` では空の完全結果を装いません。`fallback: 'grep'` のときは `index.grep(query, relativeFile)` で再確認した 1 ファイル用の [既存 grep](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/fs/tool-fs-search/README.md) 引数を取得できます。これは実行結果ではありません。ホストが同じローカル Workspace・ファイル版・権限を実行直前に確認し、既存のツール許可を通せる場合だけ `input` を渡してください。リモートやディレクトリ全体への自動フォールバックはありません。`revoked` と `closed` ではこの引き渡しも止めます。

## 検証

このディレクトリで `npm test`。一時ディレクトリの合成データだけを使い、依存導入・鍵・外部通信は不要です。`@deepseek-ai/cordis` 4.2.0 が解決できる場合は `npm run test:cordis` で実 Context の登録・注入・破棄を確認できます。
