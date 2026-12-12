# ワークスペース Kanban

DSH Web に任意で追加する右サイドバーと、同じボードを使うツールです。1 つの Workspace 内で複数の会話をまたいで進捗を共有できます。
[Issue #14](https://github.com/harupipipipi/DSH-tobkiri/issues/14)・[列と依存関係の追加条件](https://github.com/harupipipipi/DSH-tobkiri/issues/14#issuecomment-7644658500) が対象です。

## 導入

Node.js 22.19 以降と DSH Web の既存プロファイルを使います。動作確認環境は Node.js 24.24、Linux、公式 DSH 0.3.0-rc.1 の Web / Native tool registry です。
このディレクトリで次を実行して配布物を作ります。

~~~sh
npm ci --ignore-scripts
npm run build
npm test
npm pack --ignore-scripts
~~~

インストールする場合は対象のプロファイル名を確認し、[公式のプラグイン管理](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/docs/user/develop/basic/publish.md)で追加して Web を再起動します。

~~~sh
dsh plugin --profile web add ./tobkiri-workspace-kanban-0.1.0.tgz
~~~

削除は「dsh plugin --profile web remove tobkiri-workspace-kanban」です。取り外してもボードのデータは削除しません。

## 操作

1. ローカル DSH Web の登録済み Workspace で会話を開き、右サイドバーの **Kanban** を選びます。ヘッダーには Workspace の表示名、ID の先頭、現在の版を表示します。
2. 「列を追加」「列の設定」で列名と完了の意味を指定します。左右ボタンで列を並べ替え、選択欄から画面外の列へ移動できます。完了判定は表示名や並び順ではなく、カードが指す列 ID とその完了フラグで決めます。
3. 「カードを追加」で優先度、期日（時刻のない暦日）、チェックリスト、関連する会話、依存先・ブロック元・理由を編集できます。移動はカードの選択欄から行います。ブロックは表示用で、完了を強制したり禁止したりしません。循環・存在しない参照や被参照カードの削除は拒否します。
4. 同じ Workspace の別の会話にも同じボードが表示されます。他の画面での変更は「再読み込み」で確認します。競合時は上書きせずに入力を残します。残したい入力を控えた上で「入力を破棄して最新版を表示」を選んでください。
5. 会話のリンクは **参照のみ** です。リンク候補は同じ Workspace の会話 ID（現在の会話を先頭に最大 100 件）。アーカイブ等で参照できなくなったリンクは ID を隠します。リンクから会話の開始、エージェントへの割り当て、ツール呼び出し、権限付与、GitHub との同期はしません。

## エージェントによる操作

最初はツールの読み書きともに拒否します。使用する会話で「エージェントの許可」を選び、対象を確認して「15 分間許可する」を押したときだけ、その会話の現在のエージェントがボード全件を読み書き・削除できます。許可だけでは何も実行しません。**ツールを実際に使うと、内容はモデル入力や会話履歴に入ります。** 「許可を取り消す」で以後の利用を止められますが、既に履歴に入った内容は消えません。

- ツール名：**tobkiri_workspace_kanban**。最初に {"op":"read"} を呼び、返った id と version を変更ごとに boardId と version として渡します。応答は変更後のボードです。競合は KANBAN_CONFLICT、未知の列は KANBAN_COLUMN、他の Workspace の会話リンクは KANBAN_LINK として拒否します。勝手に最新版で再試行しません。
- 列操作：columnAdd（name、done）、columnEdit（columnId、name、done）、columnMove（columnId、0 起点の position）。
- カード操作：add（columnId、title）、edit（cardId と変更項目）、move（cardId、columnId）、delete（cardId）。編集項目は title、priority、due、checklist、dependsOn、blockedBy、blockReason、sessionLink です。配列は項目単位で全置換し、省略した項目は保持します。
- 会話や Workspace の選択パラメータ、許可取得操作はツールにありません。DSH のツール解決と実行ポリシーを通し、現在の Agent と Session の一致、同じローカル作業先、書き込み可能な sandbox、Plan モード外であることを確認します。許可はメモリ内のみで、期限切れ、再起動、会話の破棄・アーカイブ、権限・作業先の変更等で失効します。ツール許可はボード操作に限られ、作業ファイルの権限は変更しません。所有者が UI で直接行う編集にはエージェント許可は不要です。

## データと対象範囲

- UI はループバック・同一 Origin の認証済み所有者用です。両経路とも[公式 Workspace Registry](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/workspace/workspace/src/types.ts#L60-L110)の所属と会話ヘッダーの実在するディレクトリを照合します。所属不明、複数所属、リモート作業先、登録と異なる作業先、サブエージェントは対象外です。パスやフォルダー名から別ボードを推定しません。
- SQLite 正本はプロファイルディレクトリ内の **.tobkiri-workspace-kanban/boards.sqlite** に平文で保存します。プロファイル名と Workspace ID をキーにし、UI とツールの両方が同じトランザクションでボード ID と楽観版を照合します。同名でも Workspace ID が異なれば別のボードです。同じディレクトリを新規 Workspace として登録し直した場合も旧ボードを自動継承しません。
- 上限は 16 列・100 カード、カードごとにチェック項目、依存先、ブロック元を各 24 件、ボード JSON は 96 KiB、UI のリクエストは 32 KiB です。データ破損時に新しい空ボードで上書きしません。
- 既存の [Team](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/team/agent-team/README.md#L25-L63) の割り当てや、[会話別 Todo](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/todo/tool-todo/README.md#L26-L35) は変更しません。Team タスクとの相互変換、外部同期、リアルタイム配信、リモート Web、PTC、TUI はこの拡張の対象外です。

## 実 Web テスト

ビルド後に、公式 0.3.0-rc.1 をインストール済みの node_modules と Chromium 実行ファイルを絶対パスで指定します。

~~~sh
DSH_MODULES=/path/to/node_modules CHROMIUM=/path/to/chromium npm run test:web
~~~

一時 HOME と DSH_HOME に製品パッケージの対象ファイルを配置し、合成会話 3 件・同名の Workspace 2 件・シンボリックリンクを使います。実 Web で列・カードを編集し、別会話で許可したツールを公式の tools.execute から明示呼び出しして、競合・分離・権限取り消し・別ポート再起動を検証します。実ユーザーやプロバイダーは使いません。テスト用 IPC は独立したテストプラグインに限り、npm 配布物には含めません。
