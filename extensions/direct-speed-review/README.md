# 直結モデルの実測比較（試験版）

同じ会話で、すでに使った直結モデルの速さを比較します。**選択は変えません**。これは DSH 0.3.0-rc.1 の直結アダプターを提供するプラグインに組み込む部品です。標準設定に追加しただけでは候補の実在、本人の許可、料金、応答元は確認できないため、動作させません。

## 使い方

1. 対応するプロファイルで `/fast on` を実行。今後の通常のやり取りだけが計測対象になります。再実行すると、この会話の計測を最初からやり直します。
2. 速さを優先したいときに `/fast compare 2000` を実行。数字は 1 回の概算上限で、単位は µUSD（2000 なら 0.002 米ドル）。会話に許可された上限のほうが低ければそちらを使います。
3. 結果の行を開くと、推定時間、最初のトークンまでの時間、生成速度、料金の概算、件数、最新時刻（UTC）、除外理由が読めます。変更する場合は通常のモデル欄で自分で選びます。
4. `/fast off` で停止してメモリ上の計測値を破棄します。コマンドの結果は通常の DSH の会話記録に残ります。

コマンドはモデル送信や候補の探索を行いません。速さや料金は保証せず、支出や送信先を強制する機能でもありません。通常の送信には料金がかかる場合があります。

## 比較条件

- 同じ会話・同じ設定世代で、本人のテキスト入力が 1 件、推論なし、同じツール条件、同じ出力上限の 1 ステップ成功だけを扱います。入力は `(input / 2, input]`、出力は `(reference / 2, reference]` のトークン帯です。依頼内容を読んで分類することはしません。
- [同じ user/message に含まれ得る別の入力](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/session/src/types.ts#L303-L310) が混在するターンは除外します。ただし、[ループ自身が追加する実行環境のスナップショット](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/src/agent.ts#L445-L459) は 1 件まで許容します。空白のみの応答は [最初のトークンの時刻があっても、表示できるテキストがない](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm/src/assistant-stream.ts#L326-L364) ため対象外です。
- 公式の [sessionStats](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/session/session-stats/src/projection.ts#L124-L159) の合計は失敗・再試行を含み得ます。代わりに、同じ時刻の定義を使い、[実行中の要求](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm/src/index.ts#L66-L78)とアダプターの確認、[記録確定後のイベント](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/session/src/index.ts#L62-L75)を突き合わせます。中断・再試行・ツール呼出し・キャッシュ利用・再生・応答モデル不一致・根拠不足は除外します。
- 許可済みの直結先で、現在の登録・利用可否・必要能力・文脈長・出力上限・見積もりを満たすものだけが適格です。入力と出力の上限にそれぞれ整数単価（nUSD/token）を掛け、合計を µUSD に切り上げます。単価のないルートは対象外です。
- 計測開始後、直近 15 分の中にステップ開始と応答確定の両方が収まる実測が、現モデルを含む 2 候補以上、各 3 件以上必要です。時刻が逆行したターンは、[圧縮された応答中の負の時間差](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm/src/assistant-stream.ts#L93-L125) も含めて除外します。各回の `初回までの時間 + 生成時間 × reference / 出力トークン数` の中央値を比べ、1 位が 2 位より 10% 以上短いときだけ参考候補を示します。モデルごとのトークンの違いや混雑で順位は変わり得ます。
- 有効化は最大 16 会話、各会話の直近 128 件まで。会話 ID の下に、公開モデル識別子、世代記号、時刻、所要時間、出力数だけを結び付けます。進行判定も揮発性で、本文・応答・秘密値・認証情報を集計に保存しません。セッション破棄、登録・設定変更、無効化、再起動または 1 時間経過で破棄します。

## ホスト側の接続契約

`commands` と `llm` を inject した、信頼できる直結プラグインの所有者が 1 回だけ登録します。これはモデルに公開するツールやクライアントから自己申告できる API ではありません。

```js
import { installSpeedReview } from 'dsh-tobkiri-direct-speed-review'

const attest = installSpeedReview(ctx, sessionId => localPlans.get(sessionId))
// アダプター側でその呼出しの直結・応答・条件を確認できた場合に限り、
// 正常終了の finish を返す直前に、同じ sessionId と signal で一度だけ：
attest({ sessionId, signal }, {
  revision: capturedPlan.revision, provider: observedProvider, model: observedModel,
  kind: 'live-direct-text', attempts: 1, cached: false, replayed: false,
})
```

- `localPlans` は同期のローカルメタデータだけです。プランの形は [合成用の例](test/host.mjs) を参照。`input` は入力上限、`output` は実際の出力上限、`reference` は比較する生成量、`validUntil` は期限（Unix ミリ秒）。単価以外の料金が生じる、利用可否が分からないなど、条件を確認できない場合は承認しないでください。
- `revision` は `Symbol()` とし、プロファイル・登録先・アカウント・権限・能力・ツール構成・要求の種類・単価の一つでも変わったら新規発行します。秘密値やそのハッシュは渡しません。識別子は会話欄に出せる公開 ID だけに限定します。問い合わせや秘密の読取が必要な場合はプランを返さないでください。
- ホストが応答元・モデル・キャッシュの有無・テキストのみの同種要求であることを確認できなければ `attest` を呼びません。これは信頼された所有者の表明で、識別子から直結を推測したり、暗号学的に証明したりするものではありません。ゲートウェイ、自動代替、録画再生、模擬応答は本番の対象外です。
- [公式の選択操作](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent/src/runtime-types.ts#L53-L72) は以降の選択を記録するため、単発の優先指定には使いません。標準アダプターからの確認情報の供給と、一度限りの自動選択は未実装です。

## 合成試験

ホストと同じ `@deepseek-ai/dsh-llm@0.3.0-rc.1` が解決される状態で、このディレクトリから実行します。`test/host.mjs` は通信しない架空の受け手であり、通常のプロファイルに導入しないでください。

```sh
npm ci --ignore-scripts --legacy-peer-deps --no-audit --no-fund
npm test
npm run test:web -- /path/to/dsh/lib/bin.js /path/to/chromium
```

Web 試験は使い捨ての DSH プロファイルで標準モデル欄から 2 モデルを手動選択し、各 3 件の合成ターンを観測します。比較と予算超過、停止後もモデルを変えず、7 件目が本人の選択先に届くことを確認します。外部通信を遮断し、実モデル、認証や請求、Tauri は検証しません。
