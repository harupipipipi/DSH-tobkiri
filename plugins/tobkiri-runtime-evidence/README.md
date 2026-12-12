# 稼働状況

DSH Web のサイドバー下部から「稼働状況」を開き、各項目を展開します。出所、観測時刻、判定理由、標準画面での確認方法をまとめて表示します。設定項目の編集、接続試験、コマンド実行はありません。

## 任意導入

Node.js 22.19 以上、公式 DSH Web 0.3.0-rc.1 の標準プロファイルを想定しています。ビルドや追加ライブラリは不要です。このディレクトリで以下を実行します。導入・解除は指定プロファイルを変更します。

```sh
node --test test/evidence.test.mjs
dsh plugin --profile web add "file:$PWD"
# 解除する場合
dsh plugin --profile web remove tobkiri-runtime-evidence
```

## 判定の範囲

- **ゲートウェイ**：[Connection の接続状態と世代](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/connection/src/client/index.ts#L294-L326)がそろって初めて、このページと Host のイベント接続を「実測で確認」とします。インターネットや外部 API の疎通は保証しません。
- **Web 画面**：[Web の起動表示から切り替わった後](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-renderer/src/client/renderer.ts#L19-L43)、サイドバー項目の描画を確認した記録です。Tauri 側の起動要求、他の画面の描画、アプリ全体の正常性は判定しません。
- **現在の会話**：[メイン画面の既存のバインディング](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-session/src/client/index.ts#L442-L456)だけを対象に、[Session の状態](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/session-controller/src/client/contract/snapshot.ts#L59-L95)を読みます。初回入力の受理、実行中、待機、停止要求の失敗は別です。送信失敗のうち `session/writer-held`・`session/agent-busy` は処理後に確認できる一時的な失敗として区別します。再試行は行いません。
- **モデルの設定**：標準のモデル選択と同じ [ModelDirectory のスナップショット](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-model-selection/src/client/directory.ts#L164-L204)を読みます。「設定済み」は選択中または既定のモデルが候補にある意味です。鍵の有無、認証、応答、残高は確認しません。個別プロバイダーの一覧取得失敗は成功したグループがあっても明示し、取得全体の失敗時は件数を推測しません。[#88](https://github.com/harupipipipi/DSH-tobkiri/issues/88) の保存済みカタログ同士の比較とは別機能です。

時刻はこのページで初めて状態を確認した時刻または表示内容が変わった時刻です。サーバーの取得時刻ではありません。5分間変化がないとき、または端末時計が観測より前に戻ったときは「古い」とし、直前の判定は詳細にのみ残します。再表示では時刻を更新しません。接続が失われると会話とモデルの以前の値は隠し、古い世代や権限喪失後の通知は採用しません。

このプラグインは追加の RPC、WebSocket 送信、ストレージへの書き込みを行いません。DSH 本体の通常の接続・再接続や既存の一覧取得は停止しません。画面では定型の理由と件数のみを扱い、鍵、接続先、モデル名、会話本文、エラーの生テキストは取り込みません。

## 確認方法

Node テストは合成したローカルの通知元と権限を使用します。実機で確かめる場合は鍵のない空の一時プロファイルで起動し、会話の選択前後で状態を確認します。通信が落ち着いてから開発ツールで HTTP と送信 WebSocket フレームを比較し、「稼働状況」を開いて各項目を展開しても新規問い合わせがないことを確認します。オフラインに切り替えた場合は以前の接続結果を現在の実測とせず、観測から5分経過後も同じ時刻が「古い」と表示されます。
