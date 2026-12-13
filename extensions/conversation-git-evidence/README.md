# 会話のターンと Git の固定参照を手動で関連付ける（#94）

公式 DSH Web 0.3.0-rc.1 の任意拡張です。手元の **どの会話のどのターンに、どのリポジトリのコミットを関連付けたか** を読み返せます。Git コマンドやネットワーク照会は行いません。Git 操作の自動監査や push の受領確認ではありません。

## 使い方

内容を確認し、必要な依存関係を解決できるローカルの Web プロファイルだけに導入します。例：

```sh
cd extensions/conversation-git-evidence
dsh plugin --profile web add "link:$PWD" --offline --ignore-scripts
dsh --profile web --host 127.0.0.1 --no-open
```

旧版から更新する場合は、Web ホストを再起動してすべてのタブを再読み込みしてください。保存形式は同じですが、確認対象のターンと変更前の版を通信に追加したため、新旧のやり取りは受け付けません。

1. 通常の会話で、終了したターンの末尾にある **Git を関連付ける** を押します。画面の作業場所・会話 ID・ターン番号を照合してください。
2. **commit の固定参照** には `https://github.com/owner/repo/commit/` に続く 40 桁の完全な SHA を入力します。ブランチ、短縮 SHA、クエリー、フラグメント、認証付き URL 等は受け付けません。URL はアクセスせず、所有者名・リポジトリ名を小文字に正規化して SHA と分けます。
3. 手元の単一コミットの `.patch` があれば、任意で先頭の SHA も照合できます。形式が不明・不一致なら、ファイルを選び直すか照合を解除しない限り保存できません。照合するのはブラウザ内で先頭の `From <40桁SHA> Mon Sep 17 00:00:00 2001` 行だけ（LF/CRLF、ファイル上限 16 MiB）です。パッチ本体やファイル名を収集・保存・送信しません。**これはヘッダーの一致だけで、リポジトリ・内容・署名・実行者の証明ではありません**。
4. **push** には「不明（受領証なし）」または「失敗（本人申告）」だけを選べます。対象が明確なら同じ固定 URL を、SHA が分からなければ `owner/repo` だけを入力します。失敗・結果不明の commit はハッシュを作らず `owner/repo` のみで記録します。秘密や自由記述は入れないでください。
5. 表示を確認し、チェックを入れ、**手動リンクを保存**。セッションパネルの **この会話の Git リンク** から同じ一覧を開けます。**ターン N へ** で表示中の元ターンに戻ります。長い会話で当該ターンがまだ画面に読み込まれていない場合は、先に標準のターン移動で読み込んでください。
6. 誤りがあれば **解除 → このリンクだけ解除**。変更されるのはこの拡張の関連付けだけで、会話、コミット、リポジトリは変更されません。削除予定の会話のリンクは、その前に解除してください。

## 何を確認するか

- [会話末尾の公式スロット](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-chat/src/client/chat/TurnTailNodeView.tsx#L43-L51) と [セッションパネル](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-session-panel/README.md#L50-L55) から利用者が開いたときにのみ取得します。ローカル待受（127.0.0.1 または ::1）、認証済み owner、会話とワークスペース双方の権限、所属、有効な通常セッションを確認します。アーカイブ、他の会話、親から継承したターン、サブエージェント起点は対象外です。
- 選んだターンとこの会話に既に関連付いたターンについて、ホストが [公式の範囲指定読出し](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/session/src/session.ts#L92-L111) で各 `turn/start`・`turn/end` の位置、時刻、番号を照合します。これは会話の位置の確認であり Git の実行時刻との照合ではありません。会話ログを一括取得したり、シェルのコマンド・出力やファイル変更から操作を推定したりしません。
- 保存は [既設の storageDomain](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/storage/storage-domain/README.md#L10-L12)。プロファイル、ワークスペース、会話と作成世代等から導くキーの下に、ターンの両端・リポジトリ名・完全な SHA（不明なら null）・操作種別・手動の区分・パッチ先頭との一致有無のみを保管します。別のイベントログ、端末ログ、モデル入力、認証用フィールド、会話本文、パス、生 URL を追加しません。ハッシュ化は暗号化ではなく、保存した参照は同じホームを読める人から隠せません。
- 1 会話 64 件まで。ターン・操作・リポジトリ・SHA が同じものは 1 件です。新しい記録のために古いものを消しません。同じホスト内では変更を直列化します。表示時の版は、選択したターンの両端・現在の会話の世代・作業場所・一覧の順序と各行に結び付けます。セッションパネルからの閲覧では追加できません。別ターン・再起動・会話の差し替え・追加後の解除には古い確認を使えません。競合した場合は閉じて確認し直してください。
- **「手動リンクを更新しました」は、同じホストの表を再読し、ブラウザー側でも変更前の版と期待した全件・順序・内容が一致した場合だけ** 表示します。電源断後の永続性や Git 操作の成功を証明するものではありません。応答の消失、書き戻しの不一致、処理中の権限喪失などは結果不明です。自動再試行や上書き修復はしません。別ホストから同じ保存領域を同時に変更する動作は対象外です。

## なぜ手動か

[元の Tobkiri 実装](https://github.com/harupipipipi/tobkiri/blob/39bc5814a73e71d0c4251a46937a43c794fc95a4/rumi_ai_1_10/ecosystem/defaultspack/domain/coding/git_ops.py#L333-L395) は Git を実行するコードから記録します。一方 DSH の [Workspace Changes](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/deliverables/workspace-changes/README.md#L44-L48) のイベントに残るのはターン番号で、確定した commit/push の受付票ではありません。[Forge Session](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/forge-session/README.md#L39-L45) のシェル結果やブランチからの PR 探索もこの証明には使いません。自動の対応付け、確認済みの成功状態、GitHub 以外のホスト、リポジトリ移転の追跡、非表示の履歴にまたがる横断検索は未対応です。#44 の差分レビュー、#55 の Team 試行とは独立です。

## 合成テスト

```sh
node --test test/evidence.test.mjs
# 公式 npm 版 0.3.0-rc.1 一式、Playwright、Chromium を使える隔離環境でのみ
DSH_RUNTIME=/path/to/npm-prefix CHROMIUM=/path/to/chromium node --test test/web.test.mjs
```

単体テストでは複数の会話ターン・リポジトリ、同一 ID の会話差し替え、別 SHA や並び違いの保存結果、応答消失と古い確認の再送を合成データで調べます。Web テストは一時ホームのみを使用し、公式 CLI の外向き通信と追加プロセスの起動を試験側でブロックします。リポジトリ操作・実認証・実際の会話や Git の出力は使いません。
