# ローカルメモリ

[DSH-tobkiri #10](https://github.com/harupipipipi/DSH-tobkiri/issues/10) の任意導入プラグインです。手で保存した記録を、会話をまたいで同じプロファイルから管理できます。インストールしただけではオフです。[外部メモリ MCP](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/docs/user/guide/mcp-memory.md#L5-L33) や [セッション参照](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/context/README.md#L12-L33) とは独立しています。

## 使い方

1. ワークスペースの会話画面で、右サイドバーのガイドまたは「＋」から「ローカルメモリ」を選びます。プロファイル名を確認し、「このプロファイルで有効にする」を押します。
2. 保存グループを作成または選択します。「記録を追加」で本文を入力し「保存」で確定します。未保存の入力は永続化しません。タブを閉じる、別のタブや会話に移る、接続が変わるなどで消えます。
3. 検索は選択したグループ内の本文に対する部分一致です。全角・半角や英字の大文字・小文字の違いを吸収します。空欄で検索すると全件に戻ります。「編集」で更新、「削除」→「削除を確定」でその記録を除去できます。空になったグループも削除できます。
4. 「JSON 書き出し」で対象のグループと件数を確認してから「JSON を保存」を押します。**検索で絞り込んでいても、そのグループ全件**が対象です。他のグループ、プロファイル名、内部 ID、パスは含めません。形式は `{"format":"tobkiri-local-memory/1","name":"グループ名","records":[{"text":"本文","updatedAt":"2026-01-01T00:00:00.000Z"}]}`。Web ではダウンロード要求までを表示し、ファイルの保存完了とは区別します。
5. 「グループ一覧」→「オフにする」で検索・追加・変更・書き出しを停止します。記録の消去ではありません。再度有効にすると保存済みの内容を確認できます。

## 保存と分離の境界

- [DSH が起動時に確定するプロファイル](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/boot/app-boot/src/profile-context.ts#L14-L37) の `.tobkiri-local-memory/memory.sqlite` を使います。標準では `$DSH_HOME/profiles/<name>/` 配下です。初回の有効化までこの DB は作りません。Web のポートが変わっても保存先は同じです。
- 保存範囲は「このプロファイルの、本人が選んだグループ」です。会話、作業フォルダ、OS のログイン名からグループを推測しません。同じプロファイルの所有者はどの会話からでもグループを明示的に開けます。グループは整理のための区分で、ユーザー間のアクセス制御ではありません。
- [既存の Web サーバー](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/host/webserver/src/index.ts#L500-L527) に認証必須の専用経路を追加します。ローカル所有者・ループバック・同一オリジンの JSON POST のみ。検索も毎回 DB を照会し、別の検索索引は持ちません。グループの更新番号を照合し、競合した編集では保存版と入力内容を表示します。削除済みの記録への古い編集、オフにする前のフォーム、確認後に変化したグループの書き出しは受け付けません。
- 会話やファイルを収集せず、ツール登録、モデルへの入力、MCP 呼び出し、外部送信をしません。内容の自動活用はありません。会話メモや外部文書索引とも接続しません。
- DB と [保存する JSON](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-file-actions/src/client/files.ts#L37-L67) は平文です。秘密情報は記録しないでください。削除結果は以後の検索・書き出しに反映されますが、既に開いた別画面の未反映表示や下書き、ダウンロード済みのコピー、OS のバックアップまでは消せません。プラグインの解除でも DB は残ります。
- 上限は 32 グループ、1 グループ 128 件。グループ名 40、記録 4,096、検索語 128（UTF-16 単位）。空白だけの名前・記録、ヌル文字、グループ名中の制御文字やパス区切りは使えません。

## 導入と確認

Node.js 22.19 以上と DSH Web 0.3.0-rc.1 を想定しています。このディレクトリでクライアントを生成します。React は DSH の共有モジュール、SQLite は Node.js の標準機能です。

```sh
npm ci --ignore-scripts
npm run build
npm test
```

導入する場合だけ `npm pack --ignore-scripts` を実行し、対象プロファイルを確認して `dsh plugin --profile web add ./tobkiri-local-memory-0.1.0.tgz` で追加します。解除は `dsh plugin --profile web remove tobkiri-local-memory` です。

任意の実 Web テストには、インストール済みの公式 `@deepseek-ai/dsh@0.3.0-rc.1` と Web・MCP 依存パッケージのある信頼できる `node_modules`、Chromium、Zstandard 対応 Node.js（検証時 24）を指定します。

```sh
DSH_MODULES=/absolute/path/to/node_modules CHROMIUM=/absolute/path/to/chromium npm run test:web
```

一時 HOME と DSH_HOME 内の 2 プロファイルに配布対象のファイルだけを配置し、空の合成セッションを用意します。公式 Web CLI のループバック起動、ユーザー操作、JSON 実ダウンロード、SQLite ロック、二画面の競合、削除後の再検索、CLI とブラウザの再起動を検証します。片方のプロファイルでは公式 MCP クライアントをループバックの合成サーバーに接続し、ツール検出とメモリ操作が独立していることも確認します。テストは非ローカル通信をガードし、実アカウント、外部 MCP サービス、モデル、Tauri のネイティブ画面を使用しません。
