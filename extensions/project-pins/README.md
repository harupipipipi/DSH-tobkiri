# プロジェクト内のピン（#1）

DSH Web の **Workspace を 1 つのプロジェクト**として扱います。標準の
[全体ピン](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/workspace-controller/src/commands.ts#L239-L264)
とは別に、選んだ Workspace の中だけで会話を先頭にまとめます。
#117 の独自グループとは関連付けません。

## 導入と使い方

公式 DSH 0.3.0-rc.1 のローカル Web 用オプトインプラグインです。Host に
workspaceRegistry / storageDomain / typert / remoteAccess があり、標準の
Web UI が入った環境が必要です。既存の Web プロファイルは自動変更しません。
下記は依存関係を準備済みのディレクトリから**利用者が選んだ**プロファイルに
リンクする例です。リンク先のファイルを移動すると読み込めなくなります。

```sh
cd extensions/project-pins
# この場所から package.json の dependencies と各 peer が解決できること
dsh plugin --profile web add "link:$PWD" --offline --ignore-scripts
dsh --profile web --host 127.0.0.1 --no-open
```

1. ワークスペースまたは会話の右クリックメニューから「プロジェクト内のピン…」を開きます。サイドバー下部からも開けます。
2. 対象のワークスペースを確認し、「ここに固定」「ここから外す」で変更します。同名の場合も ID で区別できます。上段がこのワークスペースの固定分で、絞り込みは会話名だけを対象にします。会話名のクリックで DSH 標準の会話画面を開きます。
3. 「全体にピン済み／全体未固定」は読み取り専用です。全体ピンは標準サイドバーの「セッションをピン留め／セッションのピン留めを解除」で変更します。

標準サイドバーの [Workspace 一覧本体は単一スロット](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-sidebar/src/client/contract/slots.ts#L68-L90)。
このプラグインはそこを奪わず、公式メニューとフッターから開く**専用一覧**で
ローカルピンを先頭に表示します。標準のグループ表示や全体履歴の順序は変えません。

## 状態・権限・復旧

- クライアントはループバック接続時のみ登録。Host の `tobkiriProjectPins/read(workspaceId)` と
  `change(workspaceId, sessionId, pinned, revision)` は owner 専用です。対象の
  Workspace、会話の権限・所属を Registry のヘッダーから検証し、アクセスできる
  対象内の ID だけを返します。プロジェクト省略時に全体操作へ切り替える経路はありません。
- Host の StorageDomain `tobkiri_project_pins` v1 に改訂番号と
  `[workspaceId, sessionId]` の組だけを保存します（最大 1,024 組）。タイトルやパスをキーにせず、
  会話本文をピン取得・変更のために読みません。Tobkiri の旧データ・`pin_scope` の
  取り込み、グローバルへの昇格、共有、会話の移動・削除はありません。
- 移動・除外・Workspace 削除で所属がなくなると該当ピンを表示せず、次の変更保存時に
  失効した組を除去します。その前に同じ ID の組へ戻った場合だけ復帰し得ます。
  別 Workspace に継承しません。アーカイブは非表示のみで、復元後は所属していれば再表示。
  サブエージェント・サイド会話・既知の空会話は一覧外です。空判定のメタデータが
  まだない会話は新規固定せず、既存のピンは維持します。
- 1 Host 内で変更を直列化し、保存完了まで固定表示を変えません。別画面で更新された場合、
  古い改訂番号では書かず最新の一覧と通知を返します。開き直し・対象切替・「再読込」で
  再取得できます。別画面のローカルピン更新の常時配信はありません。
  失敗／応答消失時は保存を断定せず「再読込」を促します。ストレージを開けない場合、
  初期化で上書きせずピン機能を停止します。ストレージ復旧後は Host を再起動してください。

## テスト

```sh
node --test test/*.test.mjs
# 任意の実 Web 回帰。下記は用意した依存と実行ファイルの絶対パスに置換
node test/real-web.mjs /path/to/prepared/node_modules /path/to/chromium
```

- 単体試験は Node 組込みのみ。RPC の型、保存失敗、同時更新、アクセス拒否、所属変更、
  削除、アーカイブは合成データで検証します。
- 実 Web 試験は Node 24、公式 DSH CLI・JSONL 永続化 0.3.0-rc.1、
  `@deepseek-ai/cordis` 4.2.0 とプラグイン依存を含む準備済み node_modules、
  ローカルの pnpm、テストから require できる Playwright（確認版 1.62.1）、
  Chromium が必要です。ダウンロードは行いません。
- 一時 HOME / DSH_HOME・新規ブラウザーで実際にプラグインをリンクし、ループバック上で
  同名 Workspace 2 件と合成会話 5 件を使用します。標準ピンとの相互独立、同名会話、
  絞り込み、古い要求の再送、変更要求の遮断、再読込、Host 再起動を確認します。
  実アカウント、モデル呼び出し、Tauri 実機、既存 Tobkiri データの移行は試験対象外です。
