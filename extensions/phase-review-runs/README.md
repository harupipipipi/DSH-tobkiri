# 段階ごとの検討（手動記録版）

[Issue #111](https://github.com/harupipipipi/DSH-tobkiri/issues/111) のうち、ローカルの DSH Web で検討の途中経過を保存・復元し、本人が次の一段階の結果を追加する部分です。**実行中のモデルや Workflow を中断・再起動する機能ではありません。** 本人が入力した公開可能な情報だけを扱います。自動取得・自動送信・課金・ツール実行はありません。

## 導入

公式 DSH 0.3.0-rc.1 の Web プロファイルに任意で追加します。依存パッケージが手元に用意されている環境で、このディレクトリから実行します。

```sh
dsh plugin --profile web add "link:$PWD" --offline --ignore-scripts
dsh web --host 127.0.0.1 --no-open
```

リンク元を移動しないでください。解除は Web を止めてから `dsh plugin --profile web remove dsh-tobkiri-phase-review-runs`。解除しても保存済みの記録は消えません。

## 使い方

1. 通常の会話を開き、右サイドバーのガイドで「段階ごとの検討」を選びます。画面を開いただけでは一覧取得や再開をしません。
2. 「新しい検討の目標」を書いて「検討を作成」。目標の具体化 → 手段の確認 → 計画 → 制作 → レビューの順です。段階の入力と自分のメモを入れ、「この一段階だけ記録して進む」を押します。進むのは記録上の次の一段階だけです。全段階を記録しても、成果や Goal の達成を証明したことにはなりません。
3. 一度閉じ、同じ会話の同じタブで「保存した検討を選ぶ」→ 目標と Run ID を確認 →「復元する」。過去の入力・記録・受付番号・判明した使用量を展開できます。復元は読み取りのみです。次の段階の記録には別操作を要します。
4. 中止する場合は「検討を中止…」から確認します。中止済みの記録は読み返せます。画面を離れたとき、未保存の入力は残りません。

### 失敗・未確認を混同しない

- **受取済みの回答（JSON）** は本人がすでに得た公開可能な原文を入力します。`{"summary":"短い結論"}` だけを適合形式とし、不適合な原文（空文字を含む）も使用量とともに保持します。「修正待ち」で引き続き人が補正するときは、元の受付番号に追記します。原文と費用は変更も再計上もしません。
- **失敗** は同じ段階で止まります。新しい結果を本人が明示した場合のみ追加できます。**実行結果が不明** は、外部への副作用をこちらでは確かめられないため、記録後の当該 Run は確認待ちのままです。成功扱い・再実行・手動の強制解除はしません。
- **保存の返信が不明** な場合は「保存状態を復元」から照合してください。検討の作成時は Run ID と目標、追記時は直前の版までの履歴、追記位置、受付番号と内容（使用量の空欄・ゼロを含む）を確認します。未照合のまま古い版が返っても、この画面では編集や一覧への切替を再開せず、書き込みを自動再送しません。
- 照合のため、同じ画面を開いている間だけ確認済みの記録と未確認の保存内容をメモリに保持します。[接続の世代](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/connection/src/client/index.ts#L61-L67) や [タブの開き直し](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-sidebar-right/src/client/tab-domain.ts#L45-L58) をまたいで過去の表示を引き継ぎません。元の資料や受付番号は手元に控えてください。画面を離れた場合や保管先を再起動した場合は、一覧から保存済みの内容を復元して自分で確認します。
- 使用量は自己申告です。トークン数と費用（100 万分の 1 米ドル）の空欄＝不明と、明示的なゼロを分けます。実測・予算消費・承認を行いません。

## 境界

- [公式 Goal](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/goal/goal/README.md#L54-L81) の状態やラウンド数は編集しません。[Workflow](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/workflow/workflow/README.md#L124-L130) はプロセス再起動をまたぐ途中値や子タスクの復元を提供しないため、実行を接続しません。通常の Session ログ、入力欄、保留中の指示、検証結果や権限の設定にも書き込みません。
- Web の登録はループバック接続限定です。Host は所有者・Session/Workspace へのアクセス・所属を照合します。アーカイブ中、子 Session、別ワークスペースに移動した場合は復元できません。許可が戻っても自動再開しません。
- 保存は公式 [Storage Domain](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/storage/storage-domain/README.md#L26-L52) の専用領域 `tobkiri_phase_review_runs` です。本人が入力した原文、使用量、Session/Workspace の識別子が平文で残ります。秘密や非公開の推論を貼らないでください。削除・自動整理は未対応です。SHA-256 は破損検知用で、署名や暗号化ではありません。
- 同じ Host 内で保存を直列化し、Run ID・版・段階 ID・受付番号を照合します。別ウィンドウの先行保存に後から古い操作を重ねません。複数 Host で同じ保管先を同時に編集する使い方は対象外です。
- 1 会話 24 Runs、1 Run 16 記録（補正・中止・失敗を含む）、目標 320・入力 2,048・結果 4,096 UTF-16 単位まで。使用量は各 0～100 億の整数または不明。保存要求の期限は 30 秒。超過や一部の制御文字を含む入力は受け付けません。

## 確認

```sh
node --test test/*.test.mjs
node test/real-web.mjs /path/to/prepared/node_modules /path/to/chromium
```

単体は Node 24 だけで試せます。`sidebar:` は固定した 5 段階の記録と模擬した画面・応答による検査です。実 Web 試験は pnpm、Playwright（確認版 1.62.1）、Chromium、展開済みの公式 DSH 0.3.0-rc.1 環境を使います。CLI、本プラグインの依存、`@deepseek-ai/cordis`、`@deepseek-ai/dsh-session-persistence-jsonl`、`@deepseek-ai/dsh-session-store` が解決できるようにします。

一時プロファイル・合成会話に限って実施します。Web 試験では二重クリック、異なる会話への非混入、Host 再起動 2 回、一覧・復元時の記録ファイルと更新時刻の不変、保存直後の応答喪失とレシートの照合を確認します。権限変更・取消・期限切れ・保管先の障害は単体試験で模擬します。実モデル、外部ツールのレシート、実アカウントは使用しません。
