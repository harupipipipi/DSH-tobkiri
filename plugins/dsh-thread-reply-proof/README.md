# Slack・Discord の返信先を検証する（オフライン試験 / Draft）

DSH Web で固定の合成会話を選び、元のチャンネル・スレッドと書き込み権限を確かめてから、
メモリ内で一度だけ返信を試せます。例えば、Discord の親チャンネルに書けても
スレッドに書けない場合や、Slack の返信の宛先が親投稿と違う場合を再現できます。

**実際のアダプターではありません。** Slack・Discord への接続、実 ID や認証情報の入力、
Webhook、Bot 登録、会話履歴やモデルへの転送、実際の送信はありません。
DSH の既存の IM、権限、承認設定を変えません。

## 使い方

Node.js 24 / DSH 0.3.0-rc.1。以下はこのディレクトリから、試験用の空のホームを使う例です。

```sh
npm pack --offline --ignore-scripts --no-update-notifier --no-audit --no-fund
export DSH_HOME="$(mktemp -d)"
dsh plugin --profile web add --offline --ignore-scripts "file:$PWD/dsh-tobkiri-thread-reply-proof-0.1.0.tgz"
dsh --profile web --host 127.0.0.1 --port 0 --no-open
```

1. ローカルのブラウザーで Web を開き、サイドバー下の「スレッド返信の検証」を選びます。初期状態は未登録です。
2. 仮想会話を1件だけ選び「登録」→「合成メッセージを受信」。この時点では試行0回です。
3. 返信文と宛先、権限を確認します。詳細を開くと、引用元・セッション世代・スレッドと権限の対応も確認できます。
4. 「確定時の条件」を選んで「この宛先に一度だけ模擬返信」。同じ投稿を再受信しても試行回数は増えません。
   条件を変えて試すにはリセットし、新しい試験として登録し直します。

| 確定時の条件 | 結果 | 試行 |
|---|---|---:|
| 別スレッドのみ許可・送信権限なし・世代交代 | 確認した権限と一致しない | 0 |
| 元投稿消失・接続不可・期限切れ | 送信先不明・利用不可・期限切れを区別 | 0 |
| 送信先も応答も一致 | 模擬返信の結果が一致 | 1 |
| 投稿拒否 | 拒否 | 1 |
| 応答なし・結果の宛先が異なる | 結果不明、再送なし | 1 |

## 宛先を決める規則

- **Slack**: [Events API](https://docs.slack.dev/apis/events-api/) のアプリ・ワークスペース・インストールと
  [公開チャンネルの通常投稿](https://docs.slack.dev/reference/events/message.channels/)を固定。
  メンバーであること、`channels:history` と `chat:write` の両方を要求します。外部共有は対象外です。
  [既存スレッド](https://docs.slack.dev/messaging/retrieving-messages/#spotting-threads)なら親の `thread_ts`、
  親投稿そのものならその `ts` を文字列のまま使い、`reply_broadcast: false` にします。
  [投稿仕様](https://docs.slack.dev/reference/methods/chat.postMessage/)に合わせ、子の時刻で別スレッドを作りません。
- **Discord**: サーバー内の [MESSAGE_CREATE](https://docs.discord.com/developers/events/gateway-events#message-create)
  と、別に保持する[チャンネル情報](https://docs.discord.com/developers/resources/channel)を照合。
  公開スレッドでは親との関係を確認し、返信先はスレッド自身です。メンバー資格、閲覧・履歴閲覧権限に加え、
  通常は `SEND_MESSAGES`、[スレッドでは `SEND_MESSAGES_IN_THREADS`](https://docs.discord.com/developers/topics/threads#permissions)
  が必要です。ロックやアーカイブは解除しません。
  [元投稿の参照](https://docs.discord.com/developers/resources/message#message-reference-structure)に
  `fail_if_not_exists: true` を指定し、通常投稿への切替とメンションを不可にします。
- **DSH との対応**: [IM のキー](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/im/src/api.ts#L33-L57)を使った設計です。
  ここでは bot・所属先・親チャンネルで chat を識別し、引用キーにも所属先とチャンネルを含めます。
  登録時の送信者一人、単一の [writable な binding](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/im/src/api.ts#L483-L491)、
  セッションと世代、対象スレッド、権限版を受信時と確定時に照合。
  標準の [event.reply](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/im/src/api.ts#L118-L133)
  はセッションの書き込み許可を確認する経路ではありません。また、[全体への書き込み許可](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/im/src/send.ts#L568-L603)
  をこの試験での特定スレッドへの許可には代用しません。最後の会話・ホーム宛ての代替送信もありません。

## 試験の境界

`dsh-tobkiri-thread-reply-proof/trial` の `createTrial()` が扱うのは固定の合成例だけです。
登録先、イベント、故障条件は列挙値、返信文は固定。任意の通信関数や送信先は渡せません。
確認票は凍結したオブジェクトで、コピーや別の試験の確認票は利用できません。
[公式の受付記録](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/im/src/send.ts#L395-L431)
と同じく処理を始める前に試行を予約し、結果の不明な試行を成功とせず再送もしません。

一試験は一投稿のみ、登録から120秒間です。これはサービスの制限ではありません。
停止・リセット・再起動をまたぐ重複排除、実際のイベントの真正性確認、権限や宛先の取得・再照合、
本人の送信承認、永続的な配信記録は未実装です。実 IM アダプターや外部の配信保証を検証するものではありません。

```sh
node --test test/*.test.mjs
# 任意: 公式 DSH 0.3.0-rc.1 のローカル npm prefix と Playwright を用意。必要なら CHROMIUM も指定。
DSH_RUNTIME=/absolute/path/to/test-npm-prefix node test/web.mjs
```

Web 試験は使い捨てホームにオフライン導入して配布ファイルを照合し、ブラウザーで4種類の会話と失敗条件を操作します。
操作中の HTTP・WebSocket 送信や外部接続、ページエラー、ダウンロードを検査します。
