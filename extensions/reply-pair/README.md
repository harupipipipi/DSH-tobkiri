# 回答照合（DSH Web、試験版）

同じ文章を何回か送ったときに、**どの入力に対する回答か**を確かめます。
通常のチャットで自分が送信済みの入力を一つ選ぶと、その会話に読み込み済みの記録と一致した回答だけに目印を付けます。
文章の一致や「いちばん新しい回答」では選びません。

[移行要件 #109](https://github.com/harupipipipi/DSH-tobkiri/issues/109) のうち、送信後の照合のみです。
音声入力と手入力の区別はしません。録音や認識、送信、再送、承認、読み上げ、停止は一切行いません。
#27 の編集、#68 の録音開始、#108 の提供先選択や、標準の操作は変わりません。

## 開き方

信頼できる同じ端末の DSH Web（0.3.0-rc.1）に本人が直接接続するときの任意プラグインです。
転送、トンネル、リモート接続には使わないでください。ループバックの表示だけでは転送を識別できません。
リポジトリ直下から、利用する Web プロファイルに追加します。ビルド済みのクライアントを同梱しています。

```sh
dsh plugin --profile web add "link:$PWD/extensions/reply-pair"
dsh web
```

1. 通常の「チャット」で、送信済みの入力にポインターを重ねるか操作列にフォーカスし、**回答照合**を押します。
2. 同じ会話の同じターンで確定した回答に目印を付けます。入力欄にも結果を表示します。
   未完了や、読み込み済みの範囲に必要な記録がない場合は、確定回答とは表示しません。
   入力の再送や古い記録の追加読込みは行いません。
3. 別の入力を選ぶと目印が移ります。「照合を解除」で表示を閉じられます。
   15秒経過、画面・会話の切替、対象行の表示解除、フォーカス喪失、接続や読み込み版の変化でも解除します。
   再接続した場合は、ページを再読み込みしてから使ってください。

## 照合の範囲

- Web 画面だけで動作します。Host 側に API・購読・保存処理はありません。
  標準画面が既に取得した [本人の初期表示](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/remote-access/src/index.ts#L249-L256)、
  ループバック、接続の初回世代、[開いている一つの会話](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-workspace/src/client/navigation.ts#L567-L598)、
  所属する一つの Workspace、標準画面の会話・Workspace アクセス判定がそろった場合だけを対象にします。
  アーカイブ、子会話、分岐、旧形式や所属不明は対象外です。
- [標準の送信済み入力ボタン](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-chat/src/client/chat/MessageItem.tsx#L367-L377) が渡す ID から、
  [選択中の Client のメモリ](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-session-status/src/client/acknowledge.ts#L39-L47) にある
  そのターン直前のキュー追加からターン終了までだけを照合します（最大256イベント）。
  [本人を示す送信 ID](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/session-controller/src/types.ts#L321-L333)、最初の単独キュー登録と取出し、
  先頭ステップの入力が一致する通常のテキスト1件が対象です。
  添付、編集・再挿入、割込み、ほかの発話が混ざる場合や証拠の欠損は不明とします。
- 正常終了した最終ステップに、中断されていないモデルのテキスト回答と `stop` の終了理由が必要です。
  回答 ID・記録位置と [標準の末尾表示](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-chat/src/client/chat/TurnTailNodeView.tsx#L43-L58) を照合します。
  本文・送信 ID・ツール内容を結果に含めません。独自の履歴読込み・永続化・ログ書込みはありません。
- これは信頼できる画面での一時的な照合です。Host 側での権限再認証や、ディスクへの保存完了確認ではありません。
  同じページで動く別のプラグインの改変を検出したり、新たな権限境界を設けたりするものでもありません。

## 音声セッションの未対応部分

[公式の認識](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/client-ui-voice-input/src/client/VoiceInput.tsx#L133-L152) は文字を下書きに挿入します。
[通常の入力通知](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-conversation/src/client/contract/composer-submission.ts#L26-L33) は、録音世代と送信 ID の対応を通知しません。
[公式の読み上げ](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/read-aloud/src/index.ts#L96-L147) は指定メッセージの保存内容と範囲を検証しますが、
[状態の型](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/read-aloud/src/types.ts#L26-L40) だけでは提供先が端末内と判断できず、
[再生・停止の操作](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/client-ui-read-aloud/src/client/mount.ts#L30-L64) は標準画面が管理します。
今回の目印は、録音との対応、正確に一度の送信、読み上げの可否、再生や停止の完了を証明するものではありません。

## 検証

```sh
cd extensions/reply-pair
npm ci --ignore-scripts
npm run build
npm test
DSH_RUNTIME=/path/to/isolated-prefix CHROMIUM=/path/to/chromium npm run test:web
```

Web テストは `@deepseek-ai/dsh@0.3.0-rc.1` の入ったテスト専用 npm prefix と対応 Chromium を使います。
実際の HOME、プロファイル、録音、既存の会話は使いません。テスト専用のアダプターで
2つの Workspace に3会話を作り、公式 Web を外部通信なしの使い捨てループバック環境で再起動して確認します。
同文の別送信、非 RPC 入力での証拠欠損、照合中の追加 HTTP・WebSocket 送信 0 件、下書き保持、
会話・画面の切替、初期表示の本人情報の差替え（テスト画面のみ）、失効、Host 切断を確認します。
実際の音声機器・認識・再生・プロバイダー、標準入力欄からの実送信、Tauri は検証対象外です。
