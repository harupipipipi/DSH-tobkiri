# グループ会話の同意と相談範囲を確認する閉鎖試験

[移行先 #53](https://github.com/harupipipipi/DSH-tobkiri/issues/53) 用の**試験のみ**です。実ユーザーが使えるグループ会話や、AI の応答機能ではありません。DSH に登録するバンドル、外向きの窓口、招待、Relay 接続、認証情報、モデル、ツールを用意しません。

同じ画面名の人や似た表記のメンションに権限を与えないこと、参加を撤回した人との**新たな**読み出しを両方向で止めること、本人が選んだ発言以外を相談対象に含めないことを、固定の合成人物で比較できます。

## 手元で試す

Node.js 24 と、公式 `@deepseek-ai/dsh` 0.3.0-rc.1 が展開された信頼できるテスト用ディレクトリを用意します。ユーザーのプロファイルやホームを指定する必要はありません。

```sh
export DSH_MODULES=/absolute/path/to/node_modules
npm test
npm run demo
```

`demo` は1人の検証者が合成の Ann（進行役）と Anna（参加者）の操作を順に選ぶ CLI です。本人確認そのものを代行しません。3回の参加操作はそれぞれ `y` で実施し、空欄なら試験を終了します。参加を受理する前は発言を閲覧できません。

- 合成会話の `@Tobkiri` はただの文字です。モデルは接続されていないため、相談票も応答も自動生成しません。
- Anna から見て、会員 ID が自分に一致する発言に「（自分）」を付けます。今回の合成発言の表示番号（初回は `2` または `3`）から選んだ1件だけを確認します。撤回・再参加で欠番があっても、表示番号を一覧の配列位置に読み替えません。空欄なら選択なしです。
- 一覧の参加版をプレビューと確定にも使用します。参加版が変わったときや確認期限を過ぎたときは記録を中止します。変更がなく、再度 `y` と答えた場合だけ非公開の未送信票を作ります。**相談票の ID は AI の実行 ID ではありません。**
- Host を破棄して同じ試験用 SQLite を再オープンします。自分の現在の参加期間に記録した未送信票を、現行版と旧版に分けて数えます。別の人の参加で旧版になっても、新しい版での確認や送信にはなりません。参加撤回を選ぶと、Ann が新たに取得できる発言からも Anna の発言が消えます。すでに読んだ内容の回収や端末からの消去は保証しません。
- データは実行ごとの一時ディレクトリ内だけで扱い、通常終了時に削除します。既存のファイル、会話やキーを指定する操作はありません。

## 試験の境界

- 実際の DSH Connection が試験内の `Peer` を作り、実際の Typert Gateway が部屋別の権限を判定します。Host が渡す `share-viewer` の形に合わせた合成 Principal と公式 `identityKeyOf` を使用します。**Relay による本人認証・共有許可は模擬**です。試験用の権限規則を既存の Liveshare に上書きしません。接続を待ち受けるサーバーは起動しません。
- 部屋に対する許可と、その部屋への参加同意は別です。試験の対象者一覧と役割は固定で、発言本文が身元・権限を指定することはできません。参加者の同意と進行役の承認がそろうまで通常会話は閉じています。参加後に投稿された内容だけが対象です。進行役が離れると全員の参加を解除します。
- 書き込みを試験用 SQLite 上で直列化し、参加版・作者別の操作 ID を検証します。同じ操作を再試行すると、同じ発言 ID と順序を返します。1室あたり128発言・64相談票までの小さな試験用スナップショットで、量産用ストレージではありません。
- 再開位置は部屋・参加世代・会員版に結び付けます。撤回・権限変更の後、過去の参加承認、未確定の相談対象、カーソルを復活させません。再参加には双方の再同意が必要です。
- 人間の発言から相談を自動推測しません。手動操作では種類 `ai` と固定 ID `tobkiri` の完全一致が必要です。本人が選んだ同じ参加期間内の自分の発言1～3件だけを対象とします。プレビューは同一 Peer で60秒間、確定後の再試行は同じ相談票を返すだけです。手動操作も実行や送信につながりません。

## なぜ標準チャットへ接続しないか

移行元 [#1331 の保留理由](https://github.com/harupipipipi/tobkiri/issues/1331#issuecomment-5438251920) と [#1231 のメンション確認](https://github.com/harupipipipi/tobkiri/issues/1231) を分けて扱います。原典の実装完了や本番利用を意味しません。

- 公式 `bb6cdc38` の [通常 Web ログイン](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/host/authentication-token/src/login-peers.ts#L180-L193) は接続ごとの Peer を持っても認可上は `owner` です。別タブや表示名を別の本人と見なしません。
- [Liveshare の閲覧者](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/liveshare/src/host/viewer-principal.ts#L20-L57) は共有 ID と発行元・テナント・主体の組を持ちますが、[共有段階](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/liveshare/README.md#L86-L94) は通常の発言と AI 呼出しを独立させる契約ではありません。[IM](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/im/README.md#L43-L58) の外部チャット振り分けも対象外です。
- [標準 prompt の要求と受領](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/session-controller/src/types.ts#L268-L283) は [既存 Agent への入力](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/session-controller/src/commands.ts#L385-L413) であり、本人の同意、メンバー版、渡す範囲、実行を1回に制限する ID をまとめて確認できません。この前提が整うまでは接続しません。

実アカウント、招待・本人認証、端末間の配信と失効、実 AI 応答と実行 ID、Web 画面、公開運用に必要な審査はいずれも範囲外です。
