# ピンチ録音（色印を使う試験版）

DSH Web で、**指先のピンクと緑の丸い印**を近づけると録音し、離すと止めます。
素手の認識ではありません。色印の条件を満たす物なら誤検出し得ます。
ジェスチャーをメッセージの送信や承認、文字起こしには使いません。

[移行要件 #68](https://github.com/harupipipipi/DSH-tobkiri/issues/68) の部分対応です。
標準のマイクボタンはそのままです。#27 の編集画面との連携、実機での許可と精度の確認は残っています。

## 利用条件

- 同じ端末に自分で起動した信頼できる DSH Web 0.3.0-rc.1 に、ブラウザーから直接接続してください。
  DSH が表示した `127.0.0.1` または `[::1]` の URL を使ってください。転送・トンネル・プロキシ環境や、提供元を確認できないプラグインがある場合は使わないでください。
  ループバックの表示だけで転送やプロバイダーのなりすましは識別できません。
- 公式 Voice Input を有効にし、準備済みの **SenseVoice** を明示選択してください。
  対象は既定 ID `sensevoice-local` の SenseVoiceSmall（INT8 / FP32）です。チェックと検証の完了を確認します。
  自動選択・クラウド・未準備は対象外です。このプラグインはモデルのダウンロードや設定変更をしません。
- カメラ・マイクの権限状態、MediaRecorder、Web Audio、ビデオフレーム通知に対応する安全なブラウザー環境が必要です。
- リポジトリ直下から、対象の Web プロファイルに任意で追加します。

```sh
dsh plugin --profile web add "link:$PWD/extensions/pinch-dictation"
dsh web
```

## 一回の流れ

1. 実行中でない通常の会話で選択範囲を解除し、挿入位置にカーソルを置いて「ピンチ」を押します。
   初期状態はオフです。直接接続を確認し「マイクだけ許可する」を押します。確認用マイクはすぐ解放します。
2. 片手の親指と人差し指に同じ大きさの丸い印を一つずつ付け、色がカメラから見えるようにします。
   「カメラを許可して待機」を押します。カメラは最長20秒。背景に同じ色がない場所で両方の印を中央に映してください。
   画面には映像を出さず、検出した色と位置だけを示します。
3. まず印の直径の4倍ほど指を離して静止します。待機の表示が変わったらゆっくりつまみます。
   **録音中**の表示を確認してから話し、指を離して終了します。再びつまんでも録音を繰り返しません。
   録音上限は10秒、公式の時間・容量制限、カメラの残り時間のうち最も短いものです。上限到達では破棄します。
4. 停止するとカメラとマイクを解放します。選べる時間は最長20秒です。必要な場合だけ「端末内で文字起こし」を押します。
   結果を確認してから「草稿に挿入」を押すと、同じ版の入力欄にだけ文字を挿入します。編集や送信は通常の入力欄で別操作です。

最初のマイク許可操作から全体で最長74秒です。「閉じて破棄」または Esc で取り消せます。待機後に印を見失ったときや、画面離脱・フォーカス喪失・
権限の失効・機器切断・接続や設定の変更を検出した場合も中止します。許可画面が遅れて完了した場合は、
届いたトラックを解放します。OS の許可自体を取り消す操作ではありません。

## データの範囲

- カメラ画像の解析はブラウザー内だけです。中央を 160×120 に縮小し、色・面積・形・間隔と時間の条件を確認します。
  フレームごとの作業配列と描画領域をクリアし、映像をファイルや通信に渡しません。
- 音声は公式の [Recording](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/client-ui-voice-input/src/client/audio.ts#L40-L188) で一回取得します。
  本人が「端末内で文字起こし」を押したときだけ、ブラウザーから同じ端末の DSH Host に
  PCM16・モノラル・16 kHz の WAV を渡します。Host から [認識ワーカー](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/speech-to-text-sensevoice/src/recognizer.ts#L253-L302)
  へも端末内通信があります。映像や会話本文は渡しません。
- [WebServer の認証必須経路](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/host/webserver/src/index.ts#L781-L794) と
  [Connection の本人認証](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/connection/src/rpc-host.ts#L87-L96) を使います。
  接続元・待受先がループバック、同一オリジン、同じ本人の Peer であることを確認します。
  マイク許可の際に音声なしで発行する券は、録音ごとに最長75秒・文字起こし1回だけです。
  録音や処理が終わる前に許可が切れた場合は、取り消してやり直してください。
- 初回に [実際の登録オブジェクト](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/speech-to-text-sensevoice/src/index.ts#L24-L41) を
  [公式 API](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/speech-to-text/src/index.ts#L227-L265) で固定します。
  Host は録音を読み始める前に券を消費し、読み終えた後にも本人・期限・選択・提供先の実体を照合します。
  そのまま同じ実体を指定した `SpeechSpec` を公式サービスに渡します。提供先 ID だけを渡して選び直したり、
  失敗時に再送したりしません。ここでの登録世代は、公式 SenseVoice が登録ごとに生成するオブジェクトの同一性です。
- 拡張が保持する WAV 配列は、受渡し・処理終了・破棄時にゼロで上書きします。ブラウザー、OS、Host、
  認識ワーカーの一時コピーまで消去できるという保証ではありません。処理開始後の取消しで、既に渡した音声は回収できません。
  生の録音・映像の保存処理は追加しません。[挿入後の文字](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-conversation/src/client/contract/input.ts#L277-L294) には通常の草稿保存が適用されます。

## 検証

```sh
cd extensions/pinch-dictation
npm ci --ignore-scripts
export DSH_RUNTIME=/path/to/isolated-prefix
npm run build
npm test
npm run test:host
CHROMIUM=/path/to/chromium npm run test:web
```

`DSH_RUNTIME` は公式 `@deepseek-ai/dsh@0.3.0-rc.1` 入りの独立 npm prefix です。
ビルドは公式録音 `audio.ts` と WAV 検証 `wave.ts` の版・SHA256 を確認し、MIT 表記と共に組み込みます。
Host テストでは公式の本人 Peer 2件と音声サービスを使い、別 Peer、期限切れ、同時使用、読取り中の同名差替えを確認します。
Web テストは使い捨てのプロファイルと外部接続を遮断したループバック Host を使います。
カメラ画像・音声・権限は合成です。公式 Recording と公式音声 API を通し、テスト専用のローカル提供先で波形を検証して
固定のテスト文字列を返します。最終事前確認後に同じ ID・同じ公開情報で別の提供先を登録するケースも含みます。
実際の OS 許可、実マイク・カメラ、色印の実環境での精度、実 SenseVoice 推論、
macOS・スマートフォン・ネイティブ WebView は未検証です。
