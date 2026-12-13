# 自分の Tobkiri から選択中の枝を移す（#91）

ローカルの DSH Web 用の任意バンドルです。Tobkiri の保存ファイルから**会話を一つ選び、その会話で最後に表示していた枝**を新規セッションとして取り込みます。未選択の枝を含むバックアップや、[受け取った共有ファイルの取り込み](https://github.com/harupipipipi/DSH-tobkiri/pull/158)とは異なります。[公式の DeepSeek インポート](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/docs/user/guide/deepseek-chat-import.md)や DSH 自身の SQLite 移行処理は変更しません。

## 試す前に

対象は公式 npm 版 DSH 0.3.0-rc.1、手元の所有者、Web の待受先が `127.0.0.1` または `::1` のときだけです。既存プロフィールの設定を自動変更しません。必要な依存パッケージを解決できるローカル環境で、内容を確認してから対象のプロファイルに導入します。例：

```sh
cd extensions/tobkiri-local-history
dsh plugin --profile web add "link:$PWD" --offline --ignore-scripts
dsh --profile web --host 127.0.0.1 --no-open
```

1. サイドバーで、**移行先**のワークスペースを右クリック → **Tobkiri のローカル履歴を移行…**。宛先のパス・通常の権限を確認します。作業ディレクトリは元の JSON から決めません。
2. 本人の `conversations.json` を選んで会話を一つ選択。構造の壊れた会話は選択肢で区別し、選択後に対象外の添付などが判明しても他の会話は選べます。JSON 全体が壊れている場合はファイルごと拒否します。
3. 「取り込む発言・元の位置・添付を確認」を開き、順序、本文、PNG、欠損数と除外数を確認します。未選択の履歴をプレビューしたりホストに送ったりしません。選択を変えると確認をやり直します。キャンセルすると何も移しません。
4. 保存先と対象を確認してチェックを入れ、**選択した枝を移行**を押して初めて選択結果を同じ DSH ホストに渡します。保存領域は同じ DSH ホームの他のプロファイルと共有される場合があります。機密を分ける必要がある場合は専用ホームを使ってください。
5. 一覧の「移行記録: …」を開き、自分で続きを入力します。自動で開く・送信する・以前のツールを再実行することはありません。本文は元の発言者に対応する未信頼の引用です。**後で送信すると履歴と画像が利用モデルに渡り得ます**。引用は権限付与や安全境界ではありません。機密や不審な指示がないことを確認してください。

保存前に [接続が切れるか世代が変わった](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/connection/src/client/index.ts#L61-L67) 場合、または移行先の一覧から同じ ID・名前・パスの組がなくなった場合、確認画面を閉じます。再接続や作業場所の復帰で選択やチェックは戻りません。移行先を選び直してください。選択変更・取消の前に始まった読み込みが後から終わっても、その結果を新しいプレビューに使いません。

## 対象範囲

- [本人用ストア v1](https://github.com/harupipipipi/tobkiri/blob/afab1692b316a80856c1ee5093b00f7c1a9519d3/tobkiri_runtime/ecosystem/rumi_conversation_store_pack/runtime/store.py#L867-L932)（`rumi.conversation-store.v1`）の UTF-8 JSON、16 MiB、1,000 会話、各 10,000 ノード、全体 30 万構文要素まで。単一ファイルなのでブラウザは選択したファイル全体のバイトと構文を読み、一覧用のタイトル・識別子・親子リンクを取り出します。本文は発言ごとの範囲だけを控え、選んだ枝だけ復号します。自動検索、旧フォルダーの探索、元ファイルの変更はしません。
- [元の選択規則](https://github.com/harupipipipi/tobkiri/blob/afab1692b316a80856c1ee5093b00f7c1a9519d3/tobkiri_runtime/tobkiri_protocol/saved_messages.py#L65-L97)に従い、`current_node_id` から親を辿り、根から順に並べます。全員が親なしなら選択位置までの配列順です。欠損した親・循環・重複 ID は拒否。移行後は一本道で、元の並び位置・ID の指紋を各発言の引用に残します。元 ID をセッションや発言の ID に使ったり、元の分岐全体を再構成したりしません。
- 完了済みのユーザー・応答 1～300 組、本文 16 KiB/発言、送信する変換結果全体 512 KiB までです。タイトルは接頭辞込み 80 バイトまで。URL 形式・既知の鍵らしい行を省略し、引用を閉じる記号などを置き換えます。**任意の機密を検出する機能ではありません**。設定、旧キー欄、承認、システムプロンプト、旧モデル指定、プロジェクト設定、ツール履歴は転記しません。
- [インラインの画像](https://github.com/harupipipipi/tobkiri/blob/afab1692b316a80856c1ee5093b00f7c1a9519d3/tobkiri_runtime/tobkiri_protocol/saved_conversation.py#L79-L121)のうち、ユーザー本文に続く静止 PNG（8 bit RGB/RGBA、非インターレース、付加チャンクなし、最大 1024×1024、各 128 KiB、1 発言 2 枠・1 会話 4 枚まで）のみ対応。構造と CRC を照合し、ブラウザで表示してから [DSH が検証・保存](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/attachment/attachment/src/index.ts#L85-L122)します。空欄・null の画像 URL は欠損数としてプレビューと発言に明記。その他の URL やパス、HTML・SVG、他形式、別の添付フィールド、ウィジェット等は解決・実行せずその会話を拒否します。

## 重複・失敗・権限

宛先の通常の権限と、[履歴付きセッション作成時の既定値](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/interaction/permission-presets/src/index.ts#L512-L551)が読取専用または作業場所内書込みで一致し、承認が確認制のときだけ許可します。不一致なら選択前に停止します。保存の各境界で所有者、ワークスペースへのアクセス、宛先、プロフィール、承認と権限を再確認します。以前の承認や設定は付与しません。

同じ受信プロファイル名と同じ旧ストア版・元プロファイル ID・元会話 ID の組から、専用の SHA-256 名前空間で UUIDv8 を構成します。タイトル、枝、作業場所、Web ポートが変わっても同じ ID です。異なる受信プロファイル名では異なる ID です。これは署名でも秘匿化でもありません。元の識別子が変わった場合や、移行後にセッションを削除した場合は再登録を防げません。

- [既存 ID の有無](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/session/session-persistence/src/index.ts#L211-L226)を調べ、既存なら出所不明として停止。ログを読まず、再接続・上書き・成功扱いもしません。競合時は公式の新規作成処理が二重作成を拒否します。
- 画像の保存、セッション作成、ワークスペース登録は一括トランザクションではありません。失敗時には [参照されない画像が残る可能性](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/account/deepseek-chat-import/src/importer.ts#L199-L208)があります。応答が失われた場合も自動再試行せず、結果不明と残留の可能性を表示します。未分類を含む一覧を確認してください。既存 ID から不完全な履歴を自動修復・削除する仕組みはありません。
- 未選択の全枝、古いプロジェクトやツール結果の資料化、JPEG 等、部分保存後の修復、デスクトップ実機は残課題です。

## 再現テスト

```sh
# 固定した v1 JSON と画面の模擬イベントのみ。保存や実接続の検証ではありません。
node --test --test-name-pattern='^preview-only:' test/migration.test.mjs
node --test test/migration.test.mjs
# 公式 npm 版 0.3.0-rc.1 一式と Playwright が解決できる独立したテスト環境でのみ
DSH_RUNTIME=/path/to/npm-prefix CHROMIUM=/path/to/chromium node --test test/web.test.mjs
```

Web テストは CLI と Chromium、一時ホーム、合成 JSON・PNG のみを使い、外向き通信を遮断します。CLI 停止後に DSH の Session API から合成の追加ターンを記録し、再起動後の表示と下書きまで確認します。モデルへの実送信・応答生成・既存プロフィールの読み書きは行いません。
