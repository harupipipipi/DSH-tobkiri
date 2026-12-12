# 共有会話を新しい会話として取り込む（#25）

手元に受け取った **Tobkiri のオフライン共有 JSON v2・添付除外版**を確認してから、
自分の Workspace に独立した会話を 1 件作る DSH Web プラグインです。
標準の [DeepSeek チャットのインポート](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/account/deepseek-chat-import/README.md)
を差し替えず、[LiveShare の発信元上での分岐](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/docs/subsystems/liveshare.md#forks-and-their-ceiling)も使いません。

## 使い方

ローカルの公式 DSH 0.3.0-rc.1 Web、owner 向けです。リンク先で package.json の
依存関係とその peer が解決できる環境を用意し、利用者が選んだプロファイルで導入してください。
下記は Web プロファイルへのリンク例です。自動導入や標準設定の書き換えは行いません。

```sh
cd extensions/shared-conversation-import
dsh plugin --profile web add "link:$PWD" --offline --ignore-scripts
dsh --profile web --host 127.0.0.1 --no-open
```

1. サイドバーで**受け取り先**の Workspace を右クリックし、「共有会話のコピーを取り込む…」を開きます。
2. 表示された受信側の通常設定（権限・承認）を確認し、ローカルの JSON を選びます。誰から届いたものかは別途確認してください。表示する出典・作成時刻は自己申告で、SHA-256 の先頭 12 桁はファイル識別用です。署名や発信者の身元は検証しません。
3. タイトル、宛先の名前とパス、発言数と除外数、添付と欠損の一覧を確認します。「取り込む発言をすべて確認」を開き、秘密情報や不審な誘導がないか確認してください。ファイルはここまでブラウザー内だけで処理し、Host に確認するのは Workspace の権限だけです。ファイルを変更すると以前の確認は無効になります。
4. 確認欄にチェックを入れ、「新しい会話として取り込む」を押します。標準セッションを上書きしません。既存の会話を開いたままで、コピーは自動で開きません。
5. 保存後に「コピーを開く」、または標準サイドバーから「共有記録: …」を選びます。必要なら受信側でモデルを選び、**自分で**続きを入力・送信します。送信すると未信頼の引用もモデルの文脈に入ります。引用中の依頼や過去の承認を引き継がないでください。

## 対応する資料

[Tobkiri の作成処理](https://github.com/harupipipipi/tobkiri/blob/273aed66b50190b640c6b93e03cea9519b21b7f1/tobkiri_runtime/ecosystem/defaultspack/domain/share/conversation_bundle.py#L132-L203)
のうち、`rumi.defaultspack.conversation_share` v2、内側の版 1、
`visibility: local`、トークン・期限なし、read/import/continue が許可され
`continue_copy` を明示した、秘匿化済みの独立ファイルが対象です。
受け取り用の [合成サンプル](test/fixture.mjs) は次のように標準出力へ出せます。

```sh
node --input-type=module -e "import {reply} from './test/fixture.mjs'; console.log(JSON.stringify(reply()))"
```

- 完了したユーザー・応答の対を最大 32 組（除外分を含む入力は最大 64 発言）まで読み取ります。
  本文はテキストだけで、元のロールが別記されたシステム・ツール等は件数だけ表示します。
  継続中の応答、不完全な対、未知の版、不正な出典整合性は受け付けません。
- UTF-8 JSON は最大 256 KiB、発言ごと 16 KiB、変換後の資料全体 64 KiB まで。
  タイトルは「共有記録: 」込みで 80 UTF-8 バイトまでです。外部 URL 形式と
  既知の鍵・資格情報パターンを伏せ、コード引用を閉じる記号を全角化します。
  任意の秘密をすべて検出できるわけではありません。
- 添付は 0 件のみ。欠損・省略の情報は 32 件までで、名前と元発言の番号を検証して
  一覧を表示します。添付実体、壊れた欠損情報や本文内のファイルブロックは拒否します。
  ファイルを実行・展開したり、参照先を取得したりしません。
- 共有リンク、公開・期限付きの共有、読取専用、従来の history.json、DSH ZIP、
  添付本体の移行には対応しません。失効照会や URL 取得、送信側の共有機能はありません。

## 受信側の通常設定を超えないための条件

公式 [permission-presets の初期化](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/interaction/permission-presets/src/index.ts#L512-L551)
では、空の新規会話に使う利用者の通常設定と、初期履歴がある場合に補う Host の基準が
異なることがあります。たとえば通常設定が読み取り専用なのに、初期履歴を渡すことで
書き込み可になる構成では取り込みません。

- ファイル選択前に、通常の新規会話のプリセットと初期履歴付きの基準が一致し、
  両方とも読み取り専用またはワークスペース内書き込み、承認が確認制である場合だけ受け付けます。
  不一致、全権、無確認、未知の構成、確認不能の場合は拒否します。
- 確定時に表示した設定と再照合し、保存処理の各境界でも確認します。既存会話の一時的な権限を
  複製する方式ではありません。設定変更や権限の上げ下げは行いません。

## 保存と障害時の扱い

- Host API `tobkiriSharedImport/copy` は owner、既存の Workspace とその権限、
  明示的な新規作成要求、型・サイズを再検証します。Host に渡すのは確認後の
  テキストと限定した出典・件数・欠損情報だけです。元のイベント、認証情報欄、モデル設定、
  権限や添付を復元しません。出典・欠損数・未信頼である旨を各発言に記載します。
- [公式インポーターの作成手順](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/account/deepseek-chat-import/src/importer.ts#L557-L584)
  と同じく、新しい ID の完了済みイベントを構築し、空のシステム先頭だけを用意します。
  `validateSessionLog` → `sessionData.create` → `agents.createFromData(mode: create)`
  → `dispose` → `workspace.attachSession` で保存します。Host の初期化で
  受信側の既定ポリシーは記録されますが、送信元の承認・キュー・ツール呼び出しは復元せず、
  このプラグインからモデルへの要求を送りません。
- 同一 Host の直近 48 要求について ID と内容のハッシュ・結果だけをメモリーで照合し、
  同じ要求の再送による重複を抑止します。利用者が新たに確認すれば別のコピーになります。
  応答消失・保存失敗は未確認、保存後に紐付けが失敗した場合は未分類の可能性を表示します。
  既存セッションも新規コピーも自動削除しないため、再取り込み前に一覧をご確認ください。

## テスト

```sh
node --test test/*.test.mjs
# 任意の実 Web 回帰。準備済みの依存と実行ファイルの絶対パスを指定
node test/real-web.mjs /path/to/prepared/node_modules /path/to/chromium normal
node test/real-web.mjs /path/to/prepared/node_modules /path/to/chromium read-only
node test/real-web.mjs /path/to/prepared/node_modules /path/to/chromium mismatch
```

- 単体は Node 組込みのみ。版・権限・添付・件数・容量・発言順、重複要求、保存の境界を検証します。
- 実 Web は Node 24、公式 DSH CLI、JSONL 永続化 0.3.0-rc.1、Cordis 4.2.0、上記依存、
  ローカルの pnpm、テストから require 可能な Playwright（確認版 1.62.1）、Chromium を使用。
  一時 HOME / DSH_HOME と新規ブラウザーでアプリの外部接続を遮断し、
  合成データでプレビュー、取消、取り込み、既存ログ不変、受信側の既定権限、新規コピー、
  Host 再起動後の再表示と標準入力欄への下書きを検証します。通常の空セッションと
  コピーの権限イベントを比較し、不一致のプロファイルでは資料選択前の拒否を確認します。
  実アカウントや送信元は使わず、
  実モデルへの送信・応答、Tauri 実機と異なる保存バックエンドは未検証です。
