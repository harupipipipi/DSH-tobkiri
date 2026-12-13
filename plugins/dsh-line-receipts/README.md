# LINE 受領試験（送信なし / Draft）

一つのボットとグループ **または** ルーム一つに固定し、署名付きのイベントを受領候補にできるかを検査します。
再利用可能な受領判定ライブラリと、同じ処理を合成データで動かす DSH Web 画面です。
**LINE には接続しません。** 公開 Webhook、実際のボット設定、会話への転送、返信や送信権限の付与はありません。

## 画面で試す

Node.js 24 と公式 DSH 0.3.0-rc.1 で確認しました。このディレクトリから、試験用の新しいホームを使う例です。

```sh
npm pack --offline --ignore-scripts --no-update-notifier --no-audit --no-fund
export DSH_HOME="$(mktemp -d)"
dsh plugin --profile web add --offline --ignore-scripts "file:$PWD/dsh-tobkiri-line-receipts-0.1.0.tgz"
dsh --profile web --host 127.0.0.1 --port 0 --no-open
```

1. ローカルのブラウザーで DSH Web を開き、サイドバー下の「LINE 受領試験」を選びます。初期状態は停止中です。
2. どちらかの仮想宛先を選び、「受領試験を開始」を押します。実 ID や鍵の入力欄はありません。
3. 「新しいメンション」→「再配信」→「再配信で本文が変化」を押します。受領は 1 件のままです。
   別の宛先、他の人宛て、署名なし、受領期限外もそれぞれ受領されません。
4. 「停止して消去」で記録を破棄してから、別の試験先に変更します。閉じて開き直しても自動再開しません。

試験用の署名・検証鍵は試験ごとにブラウザー内で生成します。隔離した画面から通信せず、
表示するのは固定の判定名、試験先の仮名、受領版と件数だけです。実在するユーザーやグループの検索は行いません。

## 受領判定ライブラリ

Node.js からは `dsh-tobkiri-line-receipts/receipt` の `createLineReceiver(policy, verifier)` を利用できます。
合成入力の例は [テスト](./test/receipt.test.mjs) にあります。外部へ公開する HTTP ハンドラーではありません。

- `policy` は `destination`（ボット）、`kind`（group または room）、`id`（宛先一つ）。
  生成時に値を固定します。対象 ID は試験用の狭い形式（U / C / R と小文字の 16 進 32 桁）のみです。
  空やワイルドカードを全許可に変換しません。
- `verifier` は抽出不可・検証専用の HMAC-SHA256 CryptoKey です。設定・ファイル・環境変数から鍵を読みません。
- `await receiver.receive(rawBytes, signature)` は受信したままの Uint8Array と署名ヘッダー値を受け取ります。
  [LINE の署名検証仕様](https://developers.line.biz/en/docs/messaging-api/verify-webhook-signature/) に従い、
  生バイトのコピーを検証してから UTF-8 と JSON を解釈します。
  `destination` を照合し、[イベントの型・送信元・メンション](https://github.com/line/line-openapi/blob/fcbb27aa1064a193bb48ac72acaf09629d6251db/webhook.yml#L40-L351)を判定します。
- 対象は active のテキストで、指定宛先から来た、自分以外の送信者の、先頭にボット自身への構造化メンションが一つだけあるものです。
  個人チャット、送信者 ID が省略されたメッセージ、全員宛て、名前だけの文面などは受領しません。
- 結果は判定ごとの `{ code, revision? }` の配列です。例：`received`（受領）、`duplicate`（重複）、
  `changed`（同じ識別子で対象版が変化）、`foreign`（対象外）、`expired`（時刻外）、
  `temporary`（一時障害）。空イベントの疎通確認は `probe`、署名不一致は `signature` で受領なしです。
  本文、ユーザー・宛先 ID、鍵や署名を返しません。
- [再配信仕様](https://developers.line.biz/en/docs/messaging-api/receiving-messages/#webhook-redelivery)に合わせ、
  webhookEventId とメッセージ ID のダイジェストで重複を検出します。対象版は送信元、日時、本文などの
  受領判定に使う項目のダイジェストです。再配信フラグだけが変わっても受領版は同じです。
  元の記録がない再配信を新規扱いしません。受領版は受領器内の連番で、外部の承認 ID ではありません。
- `receiver.close()` で検証を止め記録を破棄します。処理は受領器内で直列化します。
  上限は 64 KiB / 10 イベント、同時待機を含め 8 件、記録 128 件です。上限到達を成功扱いせず、古い記録も自動で追い出しません。
  開始時以前、未来、発生から 120 秒以上は対象外です。これらはこの試験の制限で、LINE の配信・返信期限ではありません。

## 未接続の理由

公式 [IM 設定](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/im-connector/src/types.ts#L19-L28)
は空のチャット指定を全許可とし、[writable はセッションによる書き込みだけを制限](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/im/README.md#L285-L292)します。
この試験では IM のプラットフォーム、ルール、コマンド、ディスパッチャーを登録せず、既存の承認を変更しません。

単一受領器のメモリ内判定であり、複数プロセスや再起動をまたぐ永続的な一意登録ではありません。
実際の受信には承認済みの入口と安全な鍵管理、永続登録と会話処理の一体化が必要です。
[LINE の返信条件](https://developers.line.biz/en/reference/messaging-api/#send-reply-message)は別で、
同じ送信先と要求を確定した上での一回限りの権利、失効、結果不明時の照合も未実装です。
この画面の受領判定は、返信できることも、返信が届いたことも意味しません。

## 検証

```sh
node --test test/*.test.mjs
# 任意: 事前に DSH 0.3.0-rc.1 と Playwright をローカルに用意。必要なら CHROMIUM も指定。
DSH_RUNTIME=/absolute/path/to/test-npm-prefix node test/web.mjs
```

Web 試験は一時ホームへのオフライン導入、配布ファイル照合、実画面の合成イベント操作を行います。
試験中の外部通信、操作時の HTTP・WS 送信、ページエラー、ダウンロードを検査します。
