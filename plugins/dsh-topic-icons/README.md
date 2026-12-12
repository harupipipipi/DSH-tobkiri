# 履歴の話題アイコン

DSH Web の既存の履歴行で、時刻の隣に話題アイコンを表示する追加プラグインです。行頭の実行中・承認待ち・未読などの表示や、会話のタイトルは変更しません。ホバー時はカードに話題名が出ます。行のメニューを開いたときやキーボードで行に移動したときは、DSH 標準の仕様で時刻とアイコンが操作ボタンに切り替わります。

## 試す

対象は DSH 0.3.0-rc.1 の Web 構成です。下記は **新しい試験用の DSH_HOME** を作り、そこへプラグインを追加する例です。インストール時のパッケージ取得や DSH 本体の通信設定はプラグインとは別です。配布用デスクトップアプリへの同梱は行いません。

```sh
cd plugins/dsh-topic-icons
npm pack --offline --ignore-scripts
export DSH_HOME="$(mktemp -d)"
dsh plugin --profile web add "file:$PWD/dsh-tobkiri-topic-icons-0.1.0.tgz"
dsh --profile web
```

1. 会話を「Python の実装」に改題するとコードのアイコンが出ます。同じタイトルでも会話 ID が異なれば独立して扱います。
2. 行のメニューで「『コード』アイコンを固定」を選び、「議事録」に改題すると、その会話だけコードの表示を維持します。固定していない会話は文書に変わります。
3. 同じ DSH_HOME とプロファイルで再起動します。「話題アイコンを自動に戻す」で固定を解除すると、現在のタイトルによる判定に戻ります。

## 判定と保存

- [標準のセッション投影](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/session/session-projection/README.md)に `tobkiriTopicIcon` を登録します。新規は `chat`。DSH の `session/title` イベントを受けると、タイトルを NFKC 正規化・小文字化し、日英の固定語のうち一番先に現れた話題を選びます。同位置ならコード、文書、調査、デザイン、数学の順です。該当しないタイトルは会話に戻ります。
- [標準チェックポイント](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/session/session-projection-cache/README.md)に追加する値は固定 ID だけです。会話本文は参照せず、過去ログの走査、タイトルの複製、独自イベント追記、モデルや画像サービスへの送信はありません。保存は DSH の通常のタイミングに従います。強制終了直後などはキャッシュが古いことがあります。欠落・未知の ID は汎用アイコンを表示し、開いたときに標準の再生で復元します。未入力の空の会話には DSH が表示枠を出しません。
- Web 側は[既存の履歴行スロット](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-workspace/src/client/contract/slots.ts#L168-L220)から対象行のサマリーだけを参照します。アイコンは固定のパスを持つ装飾用 SVG です。タイトルや外部の SVG をマークアップとして扱いません。
- 手動固定はループバックの Web 画面かつ書き込み可能な DSH 設定でのみ提供します。明示操作時に `pins` の該当キーだけを版番号付きで設定・解除します。キーはこのプラグイン名と会話 ID から計算した SHA-256、値は固定 ID です。ブラウザのポートやタイトルに依存しません。プロファイルの設定は秘密情報用の保管庫ではなく、同じ設定へのアクセス権があるクライアントにも見えます。DSH のホーム側でこの設定を上書きしている場合は、その設定層の扱いに従います。会話の削除を監視しないため、不要な固定は削除前に解除してください。

## 検証

```sh
npm install --ignore-scripts
npm test
# Playwright 対応の Chromium を用意。必要なら CHROMIUM_PATH で実行ファイルを指定。
npm run test:browser
# 任意：公式 bb6cdc38 のチェックアウトを読み取り、同じ操作を実際の SessionNodeItem でも確認
DSH_SOURCE=/path/to/deepseek-harness npm run test:browser
```

テストは合成会話、一時ディレクトリの JSONL・チェックポイントと試験用プロファイルだけを使います。ブラウザはオフラインで、DSH の起動処理・設定編集・投影に実パッケージを使います。画面と Host の通信、メニューの外枠、隣接する UI 部品はテスト用です。DSH_SOURCE を指定しない場合は行自体もテスト用です。デスクトップ実機や完全な Web アプリの E2E ではありません。
