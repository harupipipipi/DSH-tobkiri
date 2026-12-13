# データだけの UI 定義

[Issue #52](https://github.com/harupipipipi/DSH-tobkiri/issues/52) と[状態・注意表示の追加条件](https://github.com/harupipipipi/DSH-tobkiri/issues/52#issuecomment-7644606078) に対応する任意の DSH Web 拡張です。**同じ JSON** を右サイドバーと、DOM を持たない記録用レンダラーに渡せます。

公式の[スロットと Component Factory](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-slots/README.md#L27-L60) や[ツールの表示型](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/tools/src/presentation.ts#L41-L75) は再実装しません。[右サイドバーの既存拡張口](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-sidebar-right/README.md#extension-seats) に固有のタブを一つ追加します。

## 使い方

このディレクトリでビルドし、任意で対象 Web プロファイルへ導入します。検証環境は Linux、Node.js 24.24、公式 DSH 0.3.0-rc.1 です。

~~~sh
npm ci --ignore-scripts
npm run build
npm test
npm pack --ignore-scripts
dsh plugin --profile web add ./tobkiri-surface-data-0.1.0.tgz
~~~

1. ローカル DSH Web を再起動し、会話の右サイドバーから **UI 定義** を選びます。
2. 「全ページ」を選択し「選択結果」を開くと、操作・対象・版・選択値の JSON を確認できます。「未確定の下書き」は合成データの所有側が拒否する例です。応答前の仮の値を取り消し、直前の確定値と結果を残します。
3. 「表示例」で進行中、完了、待機、更新、空、失敗、無効、登録削除、期限切れを確認できます。「比較を追加」で独立した 2 つ目の表示を開けます。
4. 「JSON 定義を編集」で sample.json のタイトルや部品の構成を変え、「この定義を表示」で反映します。例として choice の contract を range/2 にすると、別の操作へ切り替えず「未対応」と表示します。

タブを閉じると入力・結果は残りません。別の会話や別の表示との共有、永続化、モデルへの注入、データの送信はしません。取り外す場合は「dsh plugin --profile web remove tobkiri-surface-data」を使います。

## データ契約

[sample.json](./sample.json) が両レンダラーの入力です。JSON テキストは UTF-8 で 8 KiB まで。項目名の重複・未定義項目・型違いを拒否します。表示テキストは 180 文字単位までで、文字・数字・空白と限定した記号のみです。HTML、スクリプト、CSS、SVG、URL、import、callback、権限を指定する項目はありません。

- schema は tobkiri.surface/1、renderer は standard/1 に固定します。id は表示の識別子です。
- source は登録済みソースの id、version、target、revision とすべて一致する必要があります。期限や登録状態は定義の外で所有します。合成例の期限は表示を作ってから 5 分です。同じ表示での定義編集・表示例の切り替えでは期限を延ばしません。
- parts は以下の部品を表示順で 1〜4 件。各種 1 件までです。

| kind | 定義の残りの項目 | 表示 |
| --- | --- | --- |
| display | title、text | タイトルと本文 |
| status | なし | 進捗、経過時間、状態、詳細、注意ラベル |
| choice | operation、contract | 登録済みの選択肢と現在値 |
| stop | operation、contract | 登録済みの停止操作。権限がないため常に参照のみ |

[src/example.js](./src/example.js) はローカルの合成ソース兼登録操作です。進捗や経過時間は見本の値で、実ジョブではありません。表示だけで権限は増えません。実行できるのは合成の範囲選択のみで、所有側が認める値は cover と all です。実行時は対象・契約・ソース版・有効期限・登録の同一性を再確認し、応答内容が要求と違えば確定しません。操作の無効化・登録削除・タブ終了時は残った選択を取り消します。Host への操作、既存のツールや承認手続き、#20 の候補選択エンジンに変更はありません。

注意表示は info、danger、warning、success、neutral と、none または 2.8 秒周期の pulse のみです。非表示・画面外・視差効果を減らす設定ではアニメーションを止めます。意味は色だけではなくラベルでも伝えます。

## 登録型の進捗見本（任意）

通常は未登録です。検証用の信頼済み Client だけが、同じプロファイルで `connection`、`sessions`、`uiSession` を注入し、`tobkiri-surface-data/example` の `registerProof(ctx, binding)` に既に保持している Session の binding を渡せます。1プロファイル1件で、登録元が所有します。`publish(1)` と `publish(2)` は「固定の合成データ」と明記した進捗のみを表示します。操作、任意データの入力、実ジョブへの接続はありません。

空、対象外、未対応版、接続・Session 世代の交替では元の見本のままです。`disable()` は表示を無効にし、`dispose()` は登録を解除します。再登録時は旧登録を解除してください。記録側も同じ `proofJson` と `proofOwner` を使えます。

### 選んだ固定冊子の検証（同じ Client 内、任意）

登録だけでは何も処理しません。上記の呼び出し側が固定冊子を明示的に選んだ場合だけ、新しい登録で `checkSelected('fixed-booklet')` を一度呼べます。実際に検証するのはメモリ上の一つの定数だけです。ファイル・編集欄・会話・ジョブの内容は読みません。選択 UI は追加しません。

手動の `publish` とは同じ登録で併用できません。JSON の解析で 1/2、冊子形式と三ページの順序を検証した結果があるときだけ 2/2 です。失敗時は確認済みの工程数で止まります。記録側では Web と同じ読み取り専用の `source` を購読できます。更新ごとに `const owner = proofOwner(source.getSnapshot(), sessionId, generation, source)` として、値がある間だけ `record(owner.json, [], owner)` を呼びます。

登録者は交換前に必ず `dispose()` します。解析・検証の順に同期通知し、描画のための待ち時間は設けません。Web は最新値を読み取るため、途中の 1/2 が別のフレームに描画される保証はありません。

## 記録用レンダラー

このディレクトリで以下のように呼び出せます。インストール後の公開モジュール名は tobkiri-surface-data/record です。

~~~js
import { readFileSync } from 'node:fs'
import { record } from './src/record.js'

const json = readFileSync('sample.json', 'utf8')
const { initial, attempts } = record(json, ['all', 'draft'])
console.log(initial.kind)               // ready
console.log(attempts[0].outcome.value)  // all
console.log(attempts[1].outcome.code)   // denied
console.log(attempts[1].after.result.value) // all
~~~

記録には初期表示と、選択ごとの確認待ち・応答・確定後の意味データが残ります。表示の kind は ready、error、unsupported を区別します。選択成功時は selected、拒否時は error、使えない操作は unsupported です。共通の [surface.js](./src/surface.js) が解釈と照合を担い、DOM や表示先の実装を知りません。

## 実 Web 検証

ビルド後、公式 DSH 0.3.0-rc.1 が入った node_modules と Chromium を指定します。

~~~sh
DSH_MODULES=/path/to/node_modules CHROMIUM=/path/to/chromium npm run test:web
~~~

一時プロファイル、合成会話 2 件、ループバック接続で、配布対象のファイルを公式 Web に読み込ませます。画面と記録の結果、拒否時の復帰、期限切れ、登録削除、選択中の無効化、注意表示と動きの抑制、別タブ・会話の分離を確認します。実アカウント・プロバイダー・外部ジョブ・任意拡張の実行には使いません。
