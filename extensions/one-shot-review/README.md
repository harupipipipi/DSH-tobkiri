# 一回限りの承認を、同じワークスペース内で見比べる

[DSH Web 0.3.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87) 向けの任意の表示拡張です。承認を送る機能はありません。

1. 会話ヘッダーの「承認待ち」を開きます。現在のワークスペースに属し、閲覧できる会話で DSH が今提示している承認が、すべて未選択で表示されます。
2. 会話名・ツール・提示理由を見比べます。「保留」は一覧内の目印です。閉じると消え、待ち時間は延びません。
3. 「この要求を確認」→「標準の確認画面へ」でその会話に移動します。移動先の **DSH 標準カードで最新の対象と内容を確認** し、そこで個別に判断してください。この一覧を閉じたり、別の要求に移動したりしても回答は送られません。

## 表示できる範囲と制限

- [公式の公開一覧](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-session/src/client/index.ts#L468-L489) はこのクライアントに届いた、各会話で最も優先される要求 **1件** です。同一会話の裏にある要求や、他端末の要求を収集しません。質問・計画・アーカイブ・サブエージェント・別ワークスペースの要求は対象外です。
- [公開される承認の情報](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-approval/src/client/contract/slots.ts#L60-L149) に期限・正式な内容版・全引数はありません。表示用キーを版と見なさず、日時や失効理由も推定しません。取り下げ通知を受けた行は「提示終了」に変えます。提示の入れ替えや理由変更を検知すると選択と保留を消します。
- 移動直前にも、ワークスペースの所属、閲覧権、要求の同一性と回答可能状態を照合します。変化や取得失敗時は別の要求を開きません。[標準の画面遷移](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-workspace/src/client/navigation.ts#L309-L311) は会話単位です。遷移中の変更を固定できないため、元の要求が終了していれば移動先に別のカードが見えることがあります。
- 拡張が保存する履歴や回答はありません。一括承認、継続同意、期限の変更、認可の代行、既存の監査や失敗処理の変更もありません。正式な期限・版・全件表示には上流の追加情報が必要です。

## 導入

DSH CLI と pnpm を用意し、対象の [プロファイルにバンドルを明示的に追加](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/docs/user/develop/basic/publish.md#L79-L118)します。通常の環境と分けるための macOS / Linux の例です。

```sh
cd extensions/one-shot-review
export DSH_HOME="$(mktemp -d)"
dsh plugin --profile web add "link:$PWD"
dsh web --no-open
```

リンク中はソースを移動しないでください。終了後、同じ環境で `dsh plugin --profile web remove dsh-tobkiri-one-shot-review` で外せます。

## 試験

```sh
node --test test/review.test.mjs
npm ci --ignore-scripts
npm run test:web -- /path/to/node_modules/@deepseek-ai/dsh/lib/bin.js /path/to/chromium
```

単体試験は Node.js 標準機能のみ。Web 試験は公式 CLI、Chromium、テスト用 playwright-core が必要です。パッケージの取得と試験は別です。試験では一時ホームに合成会話を作成し、非ループバックの通信を遮断します。テスト専用のクライアントは、実際のイベント接続の代わりにローカルのダミー入力で公式の表示オブジェクトを作ります。別の会話の標準カードに戻っても判断が送られないことを確認し、許可・拒否のボタンは押しません。実権限、プロバイダー、実ツール、サーバー由来の期限切れ、Tauri の試験ではありません。
