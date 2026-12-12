# 途中で失敗した応答の本文を確認する

[Issue #40](https://github.com/harupipipipi/DSH-tobkiri/issues/40) 用の任意の DSH Web 拡張です。ローカルの通常チャットで、失敗したターンの末尾に **途中で失敗 · 未完了** と、最後の試行に残る公開本文を表示します。コピーは「途中の本文をコピー」を押した場合のみ。許可されなければ本文を選択して手動でコピーできます。

## 試す

DSH 0.3.0-rc.1 と依存パッケージが用意された環境を使います。このディレクトリで以下を実行し、ローカルの Web プロファイルに追加します。既に起動中なら追加後に再起動してください。

```sh
dsh plugin --profile web add "link:$PWD" --offline --ignore-scripts
dsh --profile web --host 127.0.0.1 --no-open
```

リンク先のファイルを移動すると読み込めなくなります。リモート接続では表示を登録しません。

## 対象をどう絞るか

- 公式 [AgentLoop](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/src/agent.ts#L481-L535) が残したイベントを、Web の `uiConversation.events` から読みます。ターンがエラーで閉じ、最後のステップの末尾で確定したのが `assistant/attempt` の場合のみ、[標準の turnTail](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-chat/src/client/chat/TurnTailNodeView.tsx#L46-L53) に表示します。通信例外などで finish が届かずに閉じた場合も対象です。
- [公開テキストとして扱われる区分](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm/src/assistant-stream.ts#L284-L292) だけを読みます。テキストの差分とその完了ブロックを重複させません。複数のテキストブロックは空行で区切り、HTML や Markdown を解釈せず表示します。実際に一文字ずつ画面に描画済みかの追跡はしません。
- 終了前・取消・再試行成功・履歴不足・最後の試行に本文がない場合は表示しません。前の試行や別のステップで補いません。推論本文、ツールの引数・結果、エラーの詳細を読み出さず、既存の診断表示にも介入しません。
- 本文に認証ヘッダー、既知の鍵形式、インラインの推論・ツールタグなどが疑われる場合はカードごと抑止します。これは補助的な判定で、未知の秘密をすべて検出できる保証はありません。形式不明・本文不一致・上限超過（4,096 レコード、256 ブロック、本文 65,536 UTF-16 コード単位または 65,536 個の圧縮テキスト断片）でも出しません。
- Host 処理、保存、送信、再試行、ツールの呼び出しは追加しません。[通常のメッセージ履歴](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/session/README.md#L130) や次のモデル入力は変わりません。入力欄の下書き（#50）を復旧する機能ではありません。

## テスト

```sh
node --test test/*.test.mjs
node test/real-web.mjs /path/to/prepared/node_modules /path/to/chromium
```

単体テストは外部依存なし。実 Web テストは Node 24、pnpm、解決可能な Playwright（確認版 1.62.1）、Chromium と、事前準備済みの公式モジュール群を使います（`@deepseek-ai/` の `dsh`、`dsh-llm`、`dsh-session`、`dsh-session-store`、`dsh-session-persistence-jsonl` は 0.3.0-rc.1、`cordis` は 4.2.0）。

一時プロファイルに拡張をオフラインで追加し、公式 JSONL 永続化に合成履歴だけを投入します。再試行後の失敗、再試行後の成功、機密らしき文字列のある失敗を並べて、通常チャット・コピー許可/拒否・再読込・Host 再起動・履歴不変を検証します。外部通信を遮断し、クリップボードはテスト用です。実プロバイダーのストリーミングや OS のクリップボードは使用しません。
