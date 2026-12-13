# Cloudflare 計画の予行（合成 Worker 専用）

[Issue #66](https://github.com/harupipipipi/DSH-tobkiri/issues/66) の作成・停止前の確認と、結果不明からの復旧を試すための任意拡張です。**実際の Cloudflare アカウントには接続しません。** 実資源を作成・公開・停止・削除する機能や、実際の所有・料金・承認を確かめる機能はありません。

## 試す

公式 DSH 0.3.0-rc.1 Web と依存パッケージを用意し、演習用の空の環境でこのディレクトリから追加します。リンク中はフォルダーを移動しないでください。

~~~sh
dsh plugin --profile web add "link:$PWD" --offline --ignore-scripts
dsh web --host 127.0.0.1 --no-open
~~~

ローカル Web の右サイドバーから「Cloudflare 計画の予行」を選び、「状態と結果票を確認」を押します。固定の4ケースがあります。

- **作成から停止まで**：作成計画の合成アカウント・資源 ID・所有タグ・変更前後の状態・版・費用欄を確認し、チェックを入れて「作成を模擬する」を押します。結果票の操作 ID と計画 SHA-256 は確認したものと同じです。停止は別の計画と確認が必要です。停止は削除ではありません。
- **応答が届かない場合**：模擬操作の結果を受け取れなかった場合、状態は「結果不明」です。再読込・再起動しても作成・停止ボタンは出ません。「再実行せずに照合」で元の操作と合成資源の明細が一致した場合だけ結果票が確定します。一致を証明できなければ不明のままです。
- **初回の作成を拒否**：変更なしの拒否が確定します。再度試すには、新しい計画の表示と確認が必要です。
- **同名だが別アカウント**：別の所有者を示す固定例です。他アカウントの明細を読み取らず、変更計画も出しません。

各演習は固定の1件で、同じ Host の所有者が別の会話から開いても共通です。停止で終了し、履歴を消去・再初期化する操作はありません。初期状態から再試験するには、下記の一時環境の試験を使ってください。

## 確認と保存の範囲

- 公開先はループバックの Web 画面です。Host 側でも毎回 DSH の呼出元が有効な owner か確認します。プロフィールや実アカウントの本人確認ではありません。会話 ID は表示の切替にだけ使い、拡張の呼出し・結果票には含めません。ユーザー入力、コード、接続先、鍵や実トークンを受け付けません。
- 計画は Host が発行して60秒で失効し、同じ演習で新しく作ると古い計画は使えません。表示内容をブラウザーで再計算し、Host でも全項目と元の版を照合します。明示的な取消・確認・Host 再起動で計画は失効します。ハッシュは内容比較用で、署名や実際の実行許可ではありません。
- [公式 StorageDomain](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/storage/storage-domain/README.md#L25-L44) に演習専用の `tobkiri_cloudflare_rehearsal` を用意し、結果票と合成資源を別々に保存します。変更前に結果不明の票を保存した上で所有者・期限・対象の一致を再確認します。その間に中断した場合も、証拠なしに再作成しません。過去の票と現在の状態は区別してください。
- ここで確認できるのは単一 Host 内の合成データに対する動作です。実プロバイダーの権限・課金確認、資格情報、分散排他、実障害後の復旧は対象外です。外部 SDK、Webhook、実行ツール、Agent、モデルは追加しません。
- 公式 [ExecHost](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/exec-host/src/types.ts#L40-L49) の登録名は資源の所有証明ではなく、[Webhook](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/webhook/README.md#L25-L41) は重複配送時にも動作します。既存のローカル・SSH ホストや、既設 Worker の固定ツールを扱う [#114](https://github.com/harupipipipi/DSH-tobkiri/issues/114) には変更を加えません。

## 試験

~~~sh
node --test test/*.test.mjs
node test/real-web.mjs /path/to/prepared/node_modules /path/to/chromium
~~~

単体試験は合成テーブルと時計を使用します。実 Web 試験には別途 Playwright が必要です。検証時は Linux、Node.js 24.24.0、Playwright 1.62.1、Chromium 152.0.7977.0、公式 DSH 0.3.0-rc.1。空の一時環境・合成会話でのみ実行し、アプリ通信はローカルに限定します。
