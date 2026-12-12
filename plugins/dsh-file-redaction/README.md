# 添付前の伏せ字（DSH Web、ローカルコピー専用）

**標準の添付に検査を追加する機能ではありません。** サイドバーの「添付前の伏せ字」から本人が選んだテキスト 1 件をブラウザ内で点検し、伏せたコピーを別名で保存します。DSH への登録・添付・送信、モデルやツールの呼び出しは行いません。送信先はありません。

## 使い方

`@deepseek-ai/dsh` 0.3.0-rc.1 の Web 用です。DSH 本体と標準パッケージを用意した上で、このディレクトリから、普段の設定と分けたプロファイルに導入する例です。

```sh
npm pack --offline --ignore-scripts
export DSH_HOME="$(mktemp -d)"
dsh plugin --profile web add --offline --ignore-scripts "file:$PWD/dsh-tobkiri-file-redaction-0.1.0.tgz"
dsh --profile web --host 127.0.0.1
```

1. 標準の添付ボタンではなく、サイドバーの **添付前の伏せ字** を開き、「ファイルを選択」から自分で内容を確認できるファイルを 1 件選びます。貼り付け、ドロップ、パス入力は使いません。
2. ファイル名・バイト数・行数・候補の理由と行番号を確認します。候補の行は全体が `[REDACTED]` に置き換わり、元の値は表示しません。変更しない行はそのまま表示されます。追加で隠す行を選んでください。
3. **検出漏れがあります。** 出力内容を最後まで読み、確認欄にチェックし、同じファイルを選び直します。名前、ブラウザが報告した種類、バイト数、全内容の SHA-256 が違う場合は中止して点検データを破棄します。行の変更後には再確認と再照合が必要です。
4. 「伏せ字版だけを保存」を押すと、変更のあるコピーだけを `redacted-copy.txt`（元の名前が同じ場合は `redacted-review.txt`）としてダウンロードします。元ファイルは変更しません。保存場所・共有・保持期間はブラウザや端末の設定によります。取り消す場合は「取り消して消去」または「閉じて破棄」を使ってください。

## 範囲と制限

- UTF-8 の単一ファイル `.txt` / `.log` / `.ini` / `.conf` のみ。最大 32 KiB、320 行、各行 1,024 UTF-16 コード単位。UTF-8 BOM と LF / CRLF は保持します。超過・不正な UTF-8・対応しない MIME・制御文字などは一部だけ読み込まずに拒否します。ブラウザで検証できない実ファイル形式やリンクの正当性までは保証しません。
- 隠しファイル、認証設定を示す一部の名前、鍵ブロック、行末のバックスラッシュによる継続行は対象外です。検出は行単位の目安です。認証・Cookie ヘッダー、設定値、URL、長い識別子、メールアドレス等に誤検知や見逃しがあります。複数行・符号化された値、独自の形式、人名などを網羅しません。何も検出されなくても安全とは判定せず、変更なしでは保存できません。
- ローカル Web の画面から、別オリジンのサンドボックス内でのみファイルを選びます。静的な画面以外の HTML は組み立てず、ファイル内容はテキストとして表示します。ネットワークの取得先を CSP で許可せず、親画面とのデータ受け渡し、独自ストレージ、ログ、分析送信は使いません。取り消し・保存後に点検用の参照を外し、ダウンロード URL を解放します。ブラウザ内部の物理消去や、他の拡張機能・画面収録からの保護は保証しません。
- この照合は選び直した時点の内容だけが対象です。その後のディスクの更新や、別の画面での添付・送信先は管理しません。標準の添付機能で元ファイルを選んだ場合、ここでの検査や伏せ字は適用されません。

## 標準経路に適用しない理由

[公式 Web のファイル取込](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-conversation/src/client/apply.ts#L510-L546)は、ファイルを受け取ると [下書きの作成中にアップロードを開始](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-conversation/src/client/service.ts#L323-L353)し、Desktop の一部はパス参照になります。[通常送信の通知](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-conversation/README.md#L153-L155)は送信を止められません。標準の全入口に共通する事前保留、送信先と内容版を一緒に確定する Host 側の再検証が必要です。[#36](https://github.com/harupipipipi/DSH-tobkiri/issues/36) のその部分は未対応です。

## テスト

```sh
npm test
# 公式 DSH 0.3.0-rc.1 を配置した独立 npm prefix と、Playwright・Chromium を用意
DSH_RUNTIME=/path/to/test-prefix CHROMIUM=/path/to/chromium node test/web.mjs
```

Node 24 の単体試験は合成テキストのみを使用します。任意の実 Web 試験も一時ホームと合成ファイルのみで、点検中の HTTP・WebSocket 送出、取り消し、同名同サイズで異なる版の拒否、伏せ字版 1 件だけの保存を検証します。
