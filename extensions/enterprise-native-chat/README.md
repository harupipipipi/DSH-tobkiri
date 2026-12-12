# watsonx.ai / OCI Generative AI : DSH テキスト会話アダプター（Draft）

DSH 0.3.0-rc.1 の [LlmAdapter](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm/src/index.ts#L185-L285) と、ホストが認証・認可した SDK クライアントの間の変換層です。既定のプロバイダーに変更はありません。

**このパッケージだけではクラウドへ接続できません。** SDK・認証ストア・モデル一覧・設定画面・登録用プラグインは含みません。起動時の登録、環境変数や資格情報の読み取り、サービス探索、HTTP、署名処理、明示操作のない送信はありません。検証相手はメモリ上の合成クライアントです。Snowflake Cortex も対象外です。

## 検証方法

Node 24.24.0 で検証。付属ロックファイルの依存がキャッシュ済みの場合、次の操作だけで再現できます。

```sh
cd extensions/enterprise-native-chat
npm ci --offline --ignore-scripts --no-audit --no-fund
npm test
```

[test/native.test.mjs](./test/native.test.mjs) の `fixture` が使い捨ての Cordis Context に本物の DSH LlmRuntime を登録し、合成の選択を使って `registerAdapter` → `prepareCall` → `stream` を検証します。既存のプロファイルを起動しません。テストが確認するのは認証済みクライアントを再取得する時点と署名担当を呼ぶ回数であり、IAMトークンの発行や実際の署名検証ではありません。

## 明示的なホスト境界

`new NativeChatAdapter(current)` は、信頼できるホストの同期関数 `current()` が返した1世代の凍結済み認可オブジェクトだけに結び付きます。公開設定、モデルからの入力、他人から受け取ったJSONを認可の証拠にはできません。

- `selection` : 凍結した平坦な値。`service, account, region, scope, scopeId, kind, target, alias, sessionId, stream` の10項目。`account` は機密でないローカル参照、`alias` は接続ごとに一意な表示用モデルID。プロバイダーは `tobkiri-watsonx-native` と `tobkiri-oci-native` の固定名。アダプターのカタログは空で、選択済みの完全一致ルートだけ解決します。セッション・アカウント・配置先・リージョンの対応はホストが事前に確認する必要があります。
- `expiresAtMs` と `signal` : 実時間の期限と AbortSignal。ホストは変更・取消・登録解除時に古いsignalを必ず中止し、新しい世代に以前のオブジェクトを再利用しないこと。承認主体や設定が変わった場合、同じ名前の別接続へ引き継ぎません。旧世代と観測したアダプターは失効したままです。
- `consume(request)` : 同期関数。ホストが本人に提示した**同じ選択と最終リクエスト**に対応する未使用の承認を原子的に消費し、その時だけ `true` を返します。リクエストはモデル向け本文を含む凍結済みの投影です。承認画面とその永続的な本人確認は別途必要です。この関数の真偽だけで本人確認ができたとは主張しません。DSH は添付等をアダプター到達前にテキストに変換する場合があります。ホストは投影前の添付と実際に送る内容の両方を確認し、選択外の情報を持ち込まないこと。
- IBMのみ `iamClient(signal)` : そのアカウントと配置先だけに認可された凍結済み `{expiresAtMs, chat(request, signal)}` を返す非同期関数。残存30秒以下なら次回に再取得し、短すぎる新規リースは拒否。世代やサービスをまたいで再利用しません。実トークンはアダプターに渡しません。[IBM IAM](https://cloud.ibm.com/docs/apis/iam-identity-token-api) と [公式 SDK の認証](https://github.com/IBM/watsonx-ai-node-sdk/blob/1bae5251b57813b6c7fa35e2fde4a8c97e5b1799/README.md#L71-L87)はホスト側の責務です。
- OCIのみ `signedOciChat(request, signal)` : その接続の公式 SDK で、リクエストごとに[署名](https://docs.oracle.com/en-us/iaas/Content/API/Concepts/signingrequests.htm)して送る境界です。秘密鍵、独自署名、IBMトークンの流用は扱いません。両社ともホストは指定された固定 origin・path・本文・DSH 帰属ヘッダーを維持し、リダイレクト、SDK自動再試行、任意URL、機密ログを禁止する必要があります。ここでは実クライアントの設定を検査・変更できません。

## 対応するデータ

- [IBM watsonx.ai](https://cloud.ibm.com/docs/apis/watsonx-ai) : Dallas・Frankfurt・Tokyo の固定エンドポイント。`project` または `space` の UUID と `model`（vendor/model）による `/ml/v1/text/chat`、または確認済みの `space` に属する `deployment` の UUID による `/ml/v1/deployments/{id}/text/chat`。ストリームはそれぞれ `chat_stream`、版は 2024-03-14 固定。デプロイ経路の本体にモデルIDや未定義のspaceフィールドは加えません。[通常は message、ストリームは delta](https://github.com/IBM/watsonx-ai-node-sdk/blob/1bae5251b57813b6c7fa35e2fde4a8c97e5b1799/src/types/vml_v1.ts#L3237-L3364) のテキストを処理します。
- [OCI](https://docs.oracle.com/en-us/iaas/digital-assistant/doc/migrate-chat-models.html) : Chicagoの `/20231130/actions/chat`、`compartment` と `model`（[ON_DEMAND](https://github.com/oracle/oci-typescript-sdk/blob/94eb19fce0b410d4aab34ea8be0dbe942988180d/lib/generativeaiinference/lib/model/on-demand-serving-mode.ts#L55-L73)）または地域入りの `endpoint`（[DEDICATED](https://github.com/oracle/oci-typescript-sdk/blob/94eb19fce0b410d4aab34ea8be0dbe942988180d/lib/generativeaiinference/lib/model/dedicated-serving-mode.ts#L31-L52)）を指定。GENERIC 形式のみ。通常は `chatResponse.choices[0]`、ストリームはデコード済みの各 `message.content` を扱い、最後の全文の再掲は重複送出せず、不一致なら失敗します。
- 両社とも応答はJSONオブジェクト、またはSDK等がSSEをデコードしたオブジェクトのAsyncIterable。生のSSEバイト列やSDK固有の外側ラッパーは非対応です。候補は1件、終了理由はstop/length。終端なし・複数候補・形式不一致を成功としません。使用量の入力/出力トークン数が揃わない場合は見積もりません。
- 入力は各メッセージにテキスト1ブロック、先頭system任意、末尾user、最大256メッセージ・合計256 KiB。ツール、追加目的、推論設定等は対象外。最大出力1〜8192トークン（省略時1024）、温度0〜1。上限30秒、DSH再試行0回。[OCI クォータ](https://docs.oracle.com/en-us/iaas/Content/API/References/apierrors.htm)や[IBMの明示的なトークンクォータ](https://www.ibm.com/support/pages/node/7186020)を汎用の429とは区別。SDKエラー原文、ヘッダー、要求本文、任意URLを診断へ転記しません。401/403は原則認可エラー、曖昧な404から地域外と断定しません。選択時の地域不一致は NATIVE_REGION_NOT_ENABLED として送信前に拒否します。

実接続を認める前に、ホスト側で資格情報・配置先の検証と失効、一回限りの承認、SDKの自動再送抑止、署名後の通信先と実際の応答フレームを接続ごとに検証する必要があります。
