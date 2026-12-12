# 保留した指示（DSH Web・手動版）

いまの会話を止めずに追加の指示を記録し、後で内容を確認して **同じ会話の空の入力欄に、未送信の下書きとして** 置きます。保留案の登録は承認でも、実行予約でもありません。

[移行先 #35](https://github.com/harupipipipi/DSH-tobkiri/issues/35) の部分実装です。Agent からの自動登録、チェックポイントの自動検知・通知、進行中の実行への挿入、新規タスクの作成はしません。

## 試す

Node.js 22.19 以降、npm、pnpm、DSH CLI（検証版 0.3.0-rc.1）が必要です。リポジトリのルートから、一時ホームで試す例です。リンク先は使用中に移動しないでください。

```sh
cd extensions/deferred-instructions
npm ci --ignore-scripts
npm run build
npm test
export DSH_HOME="$(mktemp -d)"
dsh plugin --profile web add "link:$PWD"
dsh web --host 127.0.0.1
```

1. ローカル Web で対象の会話を開き、右サイドバーの「保留した指示」→「この会話の保留を表示」を押します。対象の会話名と ID を確認します。
2. 「新規メモ」から見出し・理由・本文と確認の目安を記入します。「候補カードを選ぶ」では、同じ会話の未決定の Action Card から見出しと理由だけを取り込めます。候補の内容は未確認です。本文は必ず自分で入力してください。
3. 「保留を保存」後は、編集・先送り・別作業のメモへの分類・保留への復帰・却下ができます。「別作業のメモ」は分類のみで、新しい会話は開きません。「一覧を更新」で他の画面からの更新を確認できます。
4. 実行や入力待ちが解消し、対象の入力欄と添付が空になったら「反映内容を確認」を押します。案 ID・内容の版・由来と本文を確認し、「取り消す」か「未送信の下書きに反映」を選びます。送信は DSH 本来の別操作です。入力欄はその後も本人が編集・破棄できます。

解除するには Web 停止後、同じホームで `dsh plugin --profile web remove tobkiri-deferred-instructions` を実行します。解除は保存データの消去を意味しません。

## 境界と保存

- 自分のローカル DSH Web 専用です。右ペインは会話の入力権限があるときのみ表示します。Host では DSH Connection の所有者専用ルートを使い、ローカルの Host・Origin、開かれたルート会話、アーカイブ状態、既存の書き込み可能なモードを検査します。権限・承認は変更しません。派生会話、共有環境、複数 Host からの同時書き込みは対象外です。
- 入力した見出し・理由・本文・状態・由来はホストの Storage Domain（`tobkiri_deferred_instructions`）に会話 ID・作成日時別に平文で保存します。秘密・個人情報は入れないでください。本文ではコマンド形式や参照・コードフェンスの一部を拒否しますが、内容の安全性を判定する仕組みではありません。
- 保留案は配置済みを含め会話ごとに最大64件。却下・一覧からの除去時は本文等を除き、直近最大16件の ID・由来・版・状態を重複防止のため残します。会話や元のカード、既に配置した入力は消しません。会話削除に連動した自動消去はありません。
- 1 Host 内で操作を直列化し、一覧の版・会話の世代・状態・対象の案・本文と入力欄の変更を検査します。古い確認は無効です。配置前に予約を永続化して同じ要求の再送を拒否します。Host とブラウザーの書き込みは単一のトランザクションではありません。切断・再起動などで配置結果が不明なら「反映未確認」のまま再反映を止めます。入力欄を自分で照合してから記録を除いてください。
- 公式の [Action Cards](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/interaction/action-cards/README.md#L36-L59) の提案は読み取りのみで、カードの詳細を指示に変換したり、決定を記録したりしません。[Inbox](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent/README.md#L60-L70) の steer / followup は使わず、[標準入力欄の keep 指定](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-conversation/src/client/input/facade.ts#L357-L373) で既存の下書きを守ります。

## 再現テスト

`npm test` は実行中の登録、古い版・別の案・別世代、権限、予約の同時要求、保存失敗、配置結果不明などを合成データで検証します。実 Web テストはビルド後、独立した npm プレフィックスと Chromium を指定します。

```sh
runtime="$(mktemp -d)"
npm install --prefix "$runtime" --ignore-scripts --no-save @deepseek-ai/dsh@0.3.0-rc.1
DSH_RUNTIME="$runtime" CHROMIUM=/path/to/chromium npm run test:web
```

テストは一時ホームに公式 Session API で合成会話2件とカード1枚を作り、公式 Web プロファイルに拡張をリンクします。Host を実際に停止・再起動し、会話の分離、先送り、別作業への分類、取消、版競合、下書き保持、同一予約再送、却下を確認します。`SCREENSHOTS` に出力先を設定すると確認用画面を保存できます。実モデル・実アカウント・既存会話・外部送信は使いません。実行中の Agent を使った試験、実運用プロファイルへのインストール、複数 Host での競合は未検証です。
