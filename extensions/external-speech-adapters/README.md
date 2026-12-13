# 外部音声アダプター（Host 組み込み用・Draft）

DSH 0.3.0-rc.1 の既存の認識・読み上げサービスに、明示的に選んだプロバイダーを登録する部品です。**既定は無効です。** 認証・通信を担う本番 Host は含みません。単体では登録せず、鍵の参照、モデル探索、録音、送信、再生も行いません。

## 固定した対応範囲

2026-12-13 UTC に確認した API 仕様に基づく固定設定です。アカウントの契約・可用性を実測した一覧ではありません。どちらもクラウド向けで、登録された `ready` は Host が利用可能として登録したことを表します。

- 認識：`tobkiri-elevenlabs-scribe-v2`。ElevenLabs Scribe v2、`auto` / `ja` / `en`。16 kHz モノラル PCM16 の標準 WAV、0.1〜30秒、最大960,044バイト。`POST /v1/speech-to-text` の multipart に `model_id`・`file`、言語を指定した場合だけ `language_code` を入れます。`xi-api-key` は Host がヘッダーに適用します。`enable_logging=false` を必須とするため、対応する Enterprise 契約が必要です。非対応時に通常ログありへ変更しません。JSON 応答は128 KiB、最終テキストは UTF-16 で4,096単位まで。時間は入力長とローカルの処理経過時間です。
- 読み上げ：`tobkiri-deepgram-aura-2-fujin-ja`。Deepgram Aura-2 の日本語音声 `aura-2-fujin-ja` のみ。`POST /v1/speak` に `text` だけの JSON を渡し、`Authorization: Token …` は Host が適用します。`mip_opt_out=true` を指定します。学習利用のオプトアウトは保存ゼロの保証ではなく、料金が変わる場合があります。1区間は UTF-16 で160単位まで。`audio/wav` かつ16 kHz モノラル PCM16、30秒・960,044バイト以下のみ。応答全体の検証後、ヘッダーを除いた `pcm-s16le` を1回で返します。別形式や長さ未確定の WAV は拒否します。

出典：[ElevenLabs 認識](https://elevenlabs.io/docs/api-reference/speech-to-text/convert)・[エラー](https://elevenlabs.io/docs/help-center/technical/api-error-code-400-or-401)・[Deepgram 合成](https://developers.deepgram.com/reference/text-to-speech/speak-request)・[形式](https://developers.deepgram.com/docs/tts-media-output-settings)・[声](https://developers.deepgram.com/docs/tts-models)・[エラー](https://developers.deepgram.com/docs/errors)。

## 組み込みと選択

1. 信頼済みの Host プラグインで、認識用に `speechToText`、合成用に `textToSpeech` を inject します。`registerSpeechAdapter(ctx, { enabled: true, id }, host)` を必要な登録ごとに1回呼びます。`id` は `scribeId` または `auraId`。テストの `setup` は合成例で、本番への導入手順ではありません。
2. 認識は [DSH の保存選択](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/speech-to-text)が明示モードで、実効 ID と言語も一致したときだけ。自動選択順に入れないでください。DSH は非対応の言語ヒントを `auto` に変換するため、変換前の指定はこの境界では分かりません。
3. [読み上げ](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/text-to-speech)は本人がプロファイルの `defaultProvider` にこの ID を指定したときだけです。リクエスト別にサービスを切り替えられません。DSH は古い声の設定を先頭の声に置き換えるため、登録する声は ID に対応する1つだけです。この部品は既定や設定を書き換えません。
4. `host.id` は同じ ID、`host.signal` は失効・無効化時に必ず中止する AbortSignal です。中止またはプラグインの解除で登録を外し、進行中の処理を中断します。`host.take(meta)` は現行のアカウント・操作・本人の許可が一致したときだけ新しい1回分の `exchange(wire, signal)` 関数を同期的に発行します。不許可なら何も返しません。`meta` は ID と言語・秒数または声・文字数のみです。本人の確認や Session との対応をこのメタデータだけで証明することはできません。信頼できる許可の仕組みがない場合は組み込まないでください。
5. Host は固定の `wire.url`、POST、ヘッダー、バイト列、`wire.auth` のヘッダー名と接頭辞に従い、許可済みの資格情報だけを使い、`Response` を返す契約です。別宛先への転送、リダイレクト、再送、本文や鍵のログは禁止です。実通信を Host に任せる以上、その順守・停止をこの部品だけで保証はできません。

1回の待ち時間は15秒。失効キー・利用上限・頻度制限を判別できれば DSH の失敗コードに変換します。例外には入力、応答、資格情報、元の例外を載せません。付加情報 `outcome` は `not-sent`（送信前拒否）・`refused`（拒否応答）・`unknown`（結果不明）・`cancelled-locally`（ローカル中断）です。中断は遠隔停止や未課金の証明ではありません。公式 UI が全区分を表示するわけではありません。自動再試行や別サービスへの切替はありません。

## 検証と残件

Node.js 24 で `npm ci --ignore-scripts`、`npm test`。公式の登録・選択・実行・解除を使い、無音の合成データとメモリ上の HTTP 応答だけで検証します。実アカウント、マイク、スピーカー、通信、課金は検証していません。AssemblyAI、他のモデル、動的な一覧更新、標準認証との接続、UI 変更は含みません。会話送信、認識後の編集、録音ジェスチャー、連続セッション、音楽生成も対象外です。
