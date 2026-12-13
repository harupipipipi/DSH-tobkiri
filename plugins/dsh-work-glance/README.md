# 作業モニター（ローカル DSH Web 用、試験版）

開いている会話の **1 ターンだけ** を小窓に表示する、任意導入の Client 拡張です。
対象の会話でヘッダーの波形ボタン「作業モニターを開く」を押します。
起動時には開きません。ヘッダーか小窓の「隠す」、またはブラウザーの閉じるボタンで終了します。
作業は止まりません。もう一度ボタンを押すと、その時点の最新ターンを確認できます。

## ローカルで試す

DSH 0.3.0-rc.1 と Node.js を用意し、このディレクトリから実行します。
次の例は試験用の新しい DSH ホームを使います。いつものプロファイルには追加しません。

```sh
node --test test/*.test.mjs
npm pack --offline --ignore-scripts
export DSH_HOME="$(mktemp -d)"
dsh plugin --profile web add --offline --ignore-scripts "file:$PWD/dsh-tobkiri-work-glance-0.1.0.tgz"
dsh --profile web --host 127.0.0.1 --port 0 --no-open
```

表示されたローカル URL をブラウザーで開き、ワークスペースに所属する通常の会話で確認します。
新しい空のホームには会話がありません。この拡張は会話の作成もモデルの設定も行いません。

## 表示と終了の条件

- 公式のセッションヘッダーの一覧スロット `conversation.session.header.utilities` に
  `tobkiri.work-glance` を追加します。既存の操作、未読処理、承認や設定には介入しません。
- [会話画面](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-layout/src/client/service.ts#L18-L35)
  で選ばれた Session の binding、所属先が一つだけの Workspace、[接続世代](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/connection/src/client/index.ts#L308-L326) と現在の
  `turn/start` の番号・位置を固定します。会話の切替中に[旧画面と新画面が重なる](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-workspace/src/client/navigation.ts#L567-L598)場合や、
  一覧または会話側が空の状態を示す場合は表示しません。別パネルへの切替、接続世代、
  閲覧権限、所属先、会話、ターンの変更で閉じます。自動で別作業へ追従したり再表示したりしません。
- 公式の Session 一覧、開いた会話、`uiSession.sessionStatus` の実行状態を照合します。
  実行中の同一 Session の `pendingInteraction` に応じ、回答・計画の確認・承認の待ちを区別します。
  [待ち情報](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-session/src/client/index.ts#L38-L46)にターン番号がない場合、2ターン目以降は前の待ちと区別できないため「同期中」とします。
  個別の要求内容や有効期限は扱いません。
- 同じターンの `turn/end` がある場合だけ、終了・中止・エラーなどを区別します。
  「ターン終了」は成果物の完成や成功を保証しません。未読、待機の消失、停止だけでは完了にしません。
  不一致は「同期中」、対象不明・履歴窓に開始イベントがない場合などは「表示不可」または閉じます。
- 小窓は `about:blank` に固定の文字列だけで構成します。本文、タイトル、要求の詳細、
  ファイルパス、ID は表示しません。新たな履歴の要求、操作の送信、設定や対象の保存はありません。
  閉じると購読とタイマーを解放します。
- 「窓内で変化を通知」は毎回オフです。オンにした場合も、表示中に同じターンの状態が
  待ちや終了へ変化したときだけ、小窓の縁と文字で知らせます。OS 通知ではありません。

## 制限と確認方法

ローカルの最上位ブラウザー画面だけが対象です。308×158 の小窓を要求し、実際に表示可能な
大きさと可視性を描画時に確認するまでオンにしません。ポップアップ拒否、表示できない大きさ、
時間切れなどは「表示不可」とし、理由をヘッダーのボタンに表示します。
ブラウザーによるフォーカスや最前面表示、他の窓で隠れていないことは保証できません。
ネイティブの Electron / Tauri で別窓を実装するものではありません。デスクトップ実機は未検証です。

再現時は合成の進行中と終了済みの会話を用意し、次を確認します。

1. ポップアップを拒否してもオンにならず、自動で再試行しない。
2. 許可して開き、進行中 → 回答待ちへの変化と小窓内の通知を確認する。本文やタイトルは表示されない。
3. 隠した後も処理が継続する。再表示では通知がオフ。別の会話に切り替えると元の窓は閉じる。
4. 同じ会話で終了を確認し、ブラウザーの再読み込みや別ポートの Host 再起動で自動復帰しない。
   ボタンを押した場合だけ、その時点で確認できる状態を表示する。
