# 別の会話に下書き（DSH Web、任意導入）

**送信ボタンは追加しません。** 本人が書いて確認した文章だけを、別の既存会話の空の入力欄に置きます。送信する場合は移動後に本人が通常の入力欄から行います。[#79](https://github.com/harupipipipi/DSH-tobkiri/issues/79) の下書きまでの実装です。

## 導入・使い方

DSH Web 0.3.0-rc.1 で検証。既存の Desktop 連携、標準プロファイルや配布物は変更しません。このディレクトリで以下を実行し、選択した Web プロファイルを再起動します。

```sh
npm pack --ignore-scripts
dsh plugin --profile web add --ignore-scripts "file:$PWD/dsh-tobkiri-session-handoff-0.1.0.tgz"
```

1. ローカル Web の同じタブで、宛先を一度開き、引き渡し元の会話へ戻ります。どちらも作業・確認待ちがない状態にしてください。
2. 入力欄上の「別の会話に下書き」で、名前だけでなく ID・場所・ワークスペース・版・権限モードを確認し、1件選択します。
3. 手入力した文章（4,000 UTF-16 単位まで）を「内容を確認」で見直します。取消または Esc で破棄できます。編集に戻ると再確認が必要です。
4. 60秒以内に「下書きを置いて開く」を選択します。接続が切れると宛先の候補と確認は取り消されます。同じ画面にいる間は入力した文章が残るので、復帰後に一覧を更新し、宛先を選び直してください。「未送信」表示と宛先の入力欄を確認してください。送らない場合はそこで編集・削除できます。通常の DSH 下書きとしてブラウザに保存され得るため、秘密情報は入力しないでください。

## 範囲と拒否条件

- 同じローカル Workspace・同じ作業場所にある、本人の通常会話のみ。DSH がこのタブの最近の閲覧先として保持中の候補を最大24件照合します。未読込み・休眠・アーカイブ・子会話・フォーク・作業中・権限不明・フルアクセスは対象外です。Liveshare サービスの導入時は、外部問い合わせをせず一律拒否します。
- ループバックの本人用 Connection 経路は、候補・確認・確定時のメタデータ照合専用です。渡すのは元 ID と対象 ID のみ。会話の本文を取得せず、入力した文章も渡しません。外部送信・新規作成・起動・モデル呼出し・コマンド実行・権限変更はありません。
- 元と宛先の生存世代・ログ位置・場所・権限設定を照合し、ブラウザでも閲覧権限・入力資格・同一世代と下書きの版を再確認します。空白、行頭スラッシュ、制御文字や会話参照を拒否。下書き・添付・送信待ちがある場合は追記も上書きもしません。
- 確定の消費はこの画面で1回です。標準の [requestDraftInitialization](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-conversation/src/client/input/facade.ts#L357-L372) を `keep` で使います。別タブの変更通知は拒否に用いますが、複数タブや端末をまたぐロックではありません。併行編集を避け、結果不明時は再操作より先に入力欄を確認してください。

## #79 の残り

既存 Desktop の [Quick Ask と貼付](../../plugin/lib/client.js#L339-L400) は変更しません。公式 [session/prompt](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/session-controller/src/commands.ts#L346-L435) は requestId を重複照合しますが、[リクエスト](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/session-controller/src/types.ts#L269-L281) で期待版・生存世代・[休眠からの再開禁止](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/session-controller/src/agent.ts#L166-L186) は指定できません。通常の送信受付位置で、本人・対象・本文・期限・版を束縛した一回限りの確認と、同じ要求の受理記録の再照会が可能になるまで、この拡張では直接送信を扱いません。通常入力欄からの手動送信はこの確認とは別操作です。

## 確認

- `node --test test/*.test.mjs`（Node.js 24、外部依存なし）。同名の選択、取消、時限・権限・世代・入力競合、連打、既存文の保護と本人用照合経路を合成データで確認します。
- Web 手動確認：隔離したローカルプロファイルで同じ Workspace に元・同名宛先2件・未開封1件を用意。上記の手順で取消後の空欄、確認中の宛先の改題による拒否、正しい1件だけへの改行を含む下書き、連打と再試行時の拒否を確認します。モデルへ送信する必要はありません。
