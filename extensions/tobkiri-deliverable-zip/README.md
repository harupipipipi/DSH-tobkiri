# 提示ファイルを選んで ZIP 保存

[DSH-tobkiri #17](https://github.com/harupipipipi/DSH-tobkiri/issues/17) 用の任意の Web プラグインです。
[公式のセッション ZIP](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/deliverables/tool-present/README.md#L88-L94)
と違い、選んだ成果物の**現在の実ファイル**だけを保存します。ファイルのコピーを保存しておく仕組みではありません。

## 使い方

1. ファイルが提示された回答の下で「ファイルを選んで ZIP 保存」を開きます。対象はこの回答の [提示カード](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-deliverables/src/client/turn-deliverables.ts#L255-L266) と同じ順番です。複数の同名ファイルがある場合は、先に既存カードのプレビューで区別してください。
2. 必要な項目を個別にチェックして「選択を確認」。ここでは選択分のメタデータだけを照会します。除外するには「選び直す」でチェックを外します。
3. 番号、出力名とサイズを確認し、「この内容で ZIP を保存」を押します。この時点で初めてファイル本体を読み取ります。読み取りと ZIP 作成は「中止」で取り消せます。完成後は DSH の保存処理に渡すため、この画面での中止はできません。Web ではブラウザへのダウンロード要求までを表示し、ディスクへの保存成功とは区別します。

## 保存範囲

- [回答末尾のリスト](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-chat/src/client/chat/TurnTailNodeView.tsx#L43-L51) にだけ追加します。入力欄でのパス指定、会話横断、作業ツリーの列挙・探索、書き換え、再帰処理、モデル呼び出し、アップロードはしません。単体プレビューやセッション ZIP は置き換えません。
- DSH のローカル接続判定と、両方の読取権限が必要です。利用するのは [workspaceFiles.stat / readBytes](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/workspace-files/README.md#L28-L55) と [fileActions.save](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-file-actions/src/client/files.ts#L37-L67) です。Host のファイルシステム設定は変更しません。純粋なローカル運用にはローカルのファイルプロバイダーを使用してください。
- 現在の作業場所内に限定します。作業場所自体がドライブ直下の場合、UNC、隠し項目、明らかな鍵・認証情報の名前、一般的なアーカイブ拡張子、危険な名前、UTF-8 で180バイトを超えるファイル名などは対象外です。ディレクトリと末尾のシンボリックリンクは Host が拒否し、解決後のパスが想定と異なる場合も中止します。
- **ファイルの中身に含まれる機密情報や、文書に埋め込まれたメタデータは検出・除去しません。** 名前の検査だけでは機密情報の有無を保証できません。共有前に内容を確認してください。
- 上限は元の提示一覧128件、選択16件、1件8 MiB、合計24 MiB（データ本体）。Host の上限が厳しければそちらが優先です。サイズ不明、欠損、読取不可、部分応答、確認後にパス・サイズ・版の不一致を検知した場合は全部を中止します。読取前後に照合しますが、Host の読み取りはトランザクションではなく、同時更新の完全な検出はできません。
- ZIP は暗号化なし・無圧縮（STORE）。相対パスは1階層のファイル名のみで、作業場所、親フォルダ、説明文、チャット、別ファイル一覧を格納しません。Unicode 正規化と大文字化で衝突する名前は、選択したカードの表示順に `資料 (2).txt` のように変更し、保存前に表示します。

## 導入と検証

Node.js 22.19 以上で、このディレクトリから実行します。生成物は `lib/client.js`、React は DSH が提供します。

```sh
npm ci --ignore-scripts
npm run build
npm test
```

導入する場合だけ、使っているプロファイル名に合わせて `dsh plugin --profile web add "file:$PWD"` を実行します。解除は `dsh plugin --profile web remove tobkiri-deliverable-zip` です。

任意の実 Web テストには、公式 `@deepseek-ai/dsh@0.3.0-rc.1` とその Web 依存パッケージをインストール済みの信頼できる `node_modules`、Chromium、Zstandard 対応の Node.js（検証時 24）を指定します。

```sh
DSH_MODULES=/absolute/path/to/node_modules CHROMIUM=/absolute/path/to/chromium npm run test:web
```

一時 HOME・DSH_HOME に合成ファイルと提示イベントを作り、公式 Web CLI をループバックで起動します。Web と Host の非ローカル通信をテスト用ガードで拒否します。既存の提示カードから2件を選んでダウンロードし、展開後の名前・全バイトと、単体プレビューおよび通常のセッション ZIP を別々に検証します。実ユーザーのプロファイル、認証情報、モデル、Tauri のネイティブ保存ダイアログは使用しません。
