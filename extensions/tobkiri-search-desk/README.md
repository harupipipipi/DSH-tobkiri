# 検索ホーム（任意の Web 画面）

[DSH-tobkiri #85](https://github.com/harupipipipi/DSH-tobkiri/issues/85) のうち、入力の判定、外部へ渡す前の確認、未送信の下書き作成を扱います。既定のホーム画面や起動設定は変えません。入力や貼り付け、Enter だけでは送信・検索・画面遷移を行いません。

## 導入

Node.js 22.19 以上とローカルの DSH Web が必要です。このディレクトリで実行します。最後のコマンドだけが指定のプロファイルを変更します。

```sh
npm ci --ignore-scripts
npm test
npm run build
dsh plugin --profile web add "file:$PWD"
```

サイドバーの「検索ホーム」から開きます。解除は `dsh plugin --profile web remove tobkiri-search-desk` です。ビルドしたクライアントは DSH の React を利用します。独自サーバー、モデル設定、ツール、認証情報は使いません。

## 操作

1. 1行で短い語句・質問・URL を入力します。端末内の規則が経路と理由を提案します。語句や質問は下のボタンで経路を変更できます。
2. 「行き先を確認」または「下書きを確認」で最終内容を読みます。取り消しや Esc で戻れます。この時点でも検索・送信・草稿への書き込みはしません。
3. 60秒以内にもう一度ボタンを押した場合のみ、表示した操作を1回だけ依頼します。

| 経路 | 確定時の動作 |
| --- | --- |
| URL | 表示した HTTPS リンクだけを外部ブラウザーに渡します。URL を検索や AI の入力へ流用しません。 |
| Web検索 | 毎回、本人が検索先を選んでから、送信先・語句・実際の URL を確認します。登録先は [元の Search Home の Google 検索ページ](https://github.com/harupipipipi/tobkiri/blob/9899c209ed411255920cea847dd355bf85a6adb0/rumi_ai_1_10/ecosystem/search_home_pack/domain/safe_url.py#L53-L54) のみ。既定選択も失敗時の自動移動もありません。 |
| AI下書き | 現在開いている空の会話の入力欄へ、質問の下書きを渡します。送信はしません。 |
| 出典依頼の下書き | 最新情報を尋ねる質問には、出典と確認日を求める文面を提案します。検索は実行しません。 |

外部ページを開くと、相手先やブラウザーの履歴に残る場合があります。下書きは確定後に通常の入力欄に保存される場合があります。空の会話がない場合は新しい会話を選んでから戻ってください。既存の下書きや添付を上書きしません。

## 制約

- **秘密情報を入れないでください。** 資格情報、長い識別子、内部 URL などの典型的な形を拒否しますが、短い秘密や個人情報をすべて判別できるわけではありません。入力内容をこの拡張で履歴に保存したり、URL パラメーターとして DSH に渡したりはしません。
- 任意のホストが公開サイトかどうかをネットワーク照会なしに証明できないため、URL は画面に列挙した固定ドメインと限定した ASCII パスだけに対応します。ユーザー情報・ポート・IP・クエリ・断片・エスケープ文字や認証に関わるパスなどは拒否します。対象は最初の HTTPS URL であり、移動先の内容やその先のリダイレクトを保証しません。
- [公式 Web の外部リンク操作](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-chat/src/client/apply.ts#L301-L307) と同じ `window.open` を使います。デスクトップでは既存の [引き渡し](https://github.com/harupipipipi/DSH-tobkiri/blob/be75c395eb7f76edbb7eef571e08588a3e457f02/src-tauri/src/controls.rs#L1544-L1555) と [Rust の許可判定](https://github.com/harupipipipi/DSH-tobkiri/blob/be75c395eb7f76edbb7eef571e08588a3e457f02/src-tauri/src/controls.rs#L537-L564) を前提にします。外部ページの表示完了は確認できません。
- 公式 `ctx.web.search` は [実行時にプロバイダーを選ぶ](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/web/web/src/index.ts#L199-L239) 仕組みです。[要求単位で表示済みの提供先を固定できない](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/web/web/src/types.ts#L31-L48) ため、この拡張では呼びません。ブラウザーで検索ページを開く操作は別経路です。
- 下書きは [既存の保持中セッションのみに向けた API](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-conversation/src/client/contract/input.ts#L241-L269) を使い、確定時にも接続、会話、権限、入力可否を確認します。モデルへの送信、AI 回答の表示・保持、検索結果の取得・順位付けや引用、添付処理、会話の自動生成は対象外です。

## 再現テスト

`npm test` は入力の拒否、経路選択、再確認、宛先の変更・失効、下書きの維持を検査します。Web 試験はビルド後、信頼できる公式 DSH 0.3.0-rc.1 の依存関係と Chromium を指定します。

```sh
DSH_MODULES=/path/to/node_modules CHROMIUM=/path/to/chromium npm run test:web
```

一時プロファイルの空の合成会話だけを使います。外部への接続を遮断し、ブラウザーへ渡す関数を試験専用の記録先に差し替えます。貼り付け・Enter 時の通信、確認前の保存、未送信草稿、ターンの増加がないことを確認します。外部検索、モデル、実アカウント、デスクトップでの実遷移は試験しません。
