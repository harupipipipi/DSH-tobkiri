# UI 分離の動作確認（Web・同梱サンプル専用）

[Issue #72](https://github.com/harupipipipi/DSH-tobkiri/issues/72) のうち、今使っているブラウザーで**表示枠の接続と停止を確かめる**ための任意の診断です。動作確認を通っても、任意の第三者 UI の隔離や Host の保護が成立したわけではありません。拡張を安全と認定したり、第三者のコードを試したりするためのものではありません。

## 使い方

DSH 0.3.0-rc.1 と依存パッケージを用意し、このディレクトリからローカルの Web プロファイルに追加します。リンク中はフォルダーを移動しないでください。

~~~sh
dsh plugin --profile web add "link:$PWD" --offline --ignore-scripts
dsh web --host 127.0.0.1 --no-open
~~~

1. 会話の右サイドバーで「UI 分離の動作確認」を選びます。開いただけでは表示枠を作りません。
2. まず「表示のみ」で「新しい枠で確認」を押します。「接続済み」と表示されたら「枠を広げる」は無効のままです。「停止して破棄」で接続を閉じます。
3. 次に「枠の拡大を1回許可」と「10秒」を選んで開始します。枠の中の「枠を広げる」を押すと、枠の高さが168pxから224pxに変わり、この操作は再び無効になります。キーボードでも操作できます。
4. 期限で枠が消えます。直前のモード、経過秒数、接続の確認と拡大回数が残ります。次の開始時、タブを離れたとき、会話の切り替え時には消えます。再開は自動ではなく、操作許可も「表示のみ」に戻ります。

「接続済み」は同梱サンプルの表示枠との接続を指します。拡大を許可しただけでは拡大の動作は未確認です。接続は3秒まで待ち、利用不可・未確認なら分離なしの表示には切り替えません。別のブラウザータブに移った場合も停止します。期限は開始から10秒または45秒で、スリープ等でタイマーが遅れても処理前に期限を再確認します。

Host との[接続世代](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/connection/src/client/index.ts#L61-L67)を確認できない間は診断を開始できません。接続を失ったときや新しい接続に替わったときは、停止済みの結果も含めて前回の表示を消します。再接続後は「表示のみ」「開始前」に戻るので、改めて確認してください。

## 境界と測定範囲

- この拡張自体は通常の信頼済み Web 拡張です。ローカル Host とループバックの起点でだけ表示します。これは利用者の本人確認ではありません。Host 側にツールや API を追加せず、会話 ID は画面の切替判定にだけ使います。会話本文・認証・ファイル・ストレージにはアクセスしません。
- 中身は**同梱した固定見本と専用の短い描画器だけ**です。外部コード、任意の HTML・URL・JSON やユーザー入力を受け付けません。開始ごとに新しい iframe を作り、sandbox は allow-scripts のみ。CSP で描画器とスタイルをハッシュ指定し、外部接続を許可しません。これは設定内容であり、あらゆる通信の遮断を実証する試験ではありません。
- 見本から親の正確な起点へ専用ポートを1つ渡します。親はその枠の送信元、opaque origin の表記 `null`、版と使い捨ての表示枠 ID を確認します。`null` 単独で同一性を判断しません。以降はポート上でモード通知、準備完了、許可された場合に限り1回の拡大要求だけを扱います。Host への操作依頼やデータ転送はありません。
- 閉鎖時はタイマー・待ち受けを解除し、受領したポートを閉じて枠を除去します。接続できないときも同様です。[公式のタブ契約](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-sidebar-right/src/client/contract/slots.ts#L198-L207)では非表示とタブ削除が別なので、表示状態と中断シグナルの両方に追従します。
- [標準の文書プレビュー](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-sidebar-documentpreview/src/client/html/HtmlBody.tsx#L68-L103)はファイル表示、[#52](https://github.com/harupipipipi/DSH-tobkiri/issues/52) は宣言データの描画、[ScriptRealm](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/script-realm-iframe/README.md#L49-L53) は同一オリジンの仕組みです。いずれも変更しません。
- 未対応：第三者パッケージの選択・隔離・失効、任意コード下の耐性、Host 操作の仲介、ネイティブ環境。第三者 UI をこの診断に差し替えて使わないでください。

## 試験

~~~sh
node --test test/*.test.mjs
node test/real-web.mjs /path/to/prepared/node_modules /path/to/chromium
~~~

単体試験は固定見本の CSP、合成ポートと時計で接続待ち・期限・停止後の片付けを確認します。接続世代の交代や表示文言は、同じ合成画面と簡易フックを使う試験です。実際の Host 切断や実ブラウザーでの再接続を試すものではありません。

実 Web 試験には別途 Playwright が必要です。従来の検証環境は Linux、Node.js 24.24.0、Playwright 1.62.1、Chromium 152.0.7977.0、公式 DSH 0.3.0-rc.1。空の一時プロファイルと合成会話のみを使い、アプリの通信はローカルに限定します。実利用者、実拡張の読み込み、外部モデル、隔離の回避試験は対象外です。
