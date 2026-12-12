# 保存済みAPIキーの月間メモ

DSH Web の **設定 → モデル** の下部に、保存済みキーごとの予算とリクエスト件数を表示する任意の拡張です。設定値を表示するだけで、利用量や残額を計測せず、請求額の確定・予算到達時の停止・モデル呼び出しも行いません。

## 使い方

1. 対象の保存済みキーの行で「メモを追加」を選びます。未保存の下書きや環境変数だけのキーは対象外です。
2. 月額予算を **0.01～999999999.99 USD** の小数2桁以内、月間リクエスト数を **1～9007199254740991 件** の整数で入力します。半角数字を使い、桁区切り・符号・指数表記は使いません。
3. 「保存」で反映します。片方だけ設定できます。「編集」で片方を空欄にして保存するとその項目だけを解除し、「メモを解除」で両方を外します。キー自体には変更を加えません。

## 導入

[DSH 0.3.0-rc.1 のバンドル](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/docs/user/develop/basic/publish.md) として、使うプロファイルに明示的に追加します。以下は macOS / Linux で DSH CLI、Node.js、npm、pnpm がある場合の検証例です。依存の導入にはパッケージの取得が必要です。通常の設定を使わないように、新しいシェルで使い捨てのプロファイルを作ります。

```sh
cd extensions/key-budget-notes
npm ci --ignore-scripts
npm test
export DSH_HOME="$(mktemp -d)"
dsh plugin --profile web add "link:$PWD"
dsh web --no-open
```

リンク中はこのディレクトリを移動しないでください。停止後に同じ環境で `dsh plugin --profile web remove dsh-tobkiri-key-budget-notes` で外せます。メモも不要な場合は外す前に各行で解除してください。

## 保存先と関連付け

- [Models の設定](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-settings-models/README.md#api-keys) の `apiKeyEnv` 参照を使います。[資格情報の説明](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/credentials/credentials/src/types.ts) が `configured: true` かつ `source: file` の参照だけを表示します。OAuth・アカウント・参照なしのネイティブ認証は扱いません。
- プロファイルごとの [DSH Settings](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/docs/subsystems/settings.md) の `tobkiri-key-budget-notes.notes` に、参照名 `ref` と数値 `monthly_budget_usd` / `monthly_request_limit` だけを書きます。これは秘密の保管場所ではありません。キー本体やマスク表示、キーの指紋は記録しません。既存の資格情報の保管先・アクセス権も変更しません。書き込みには表示時の版を渡し、競合時は自動で上書きしません。
- 同じ参照を共有するプロバイダーは1行です。同じ参照でのキー置換時はメモを保持し、別の参照へはコピーしません。保存キーの削除または環境変数への切り替わりをホストが確認したときに、その参照のメモを削除します。資格情報や設定の変更通知と起動時に再確認し、取得失敗は削除とみなしません。
- 参照は鍵本体の識別子ではありません。停止中などに削除と同じ参照への再登録が両方済んだ場合、置換と区別できません。別用途のキーに使い回す場合は先にメモを解除してください。読み取り専用プロファイルや競合時には、古いメモの削除が保留されることがあります。

## オフラインテスト

`npm test` は Cordis と設定スキーマを使って、無効値、置換、削除、取得失敗、競合、終了時の挙動を確認します。信頼した [公式ソース](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87) と Chromium がある場合、次のテストでは公式クライアントローダー・スロット・React と、合成メタデータの代替サービスを使います。実キー・アカウント・推論は不要です。

```sh
DSH_SOURCE=/path/to/deepseek-harness CHROMIUM=/path/to/chromium npm run test:ui
```
