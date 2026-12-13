# /modelinherit：子Agent・Workflow・レビューのモデル継承を比べる

同じモデル名でも、呼び出し方によって親の思考設定を引き継ぐ場合と、未指定になる場合があります。`/modelinherit` は 3 種類の希望と、DSH が各経路に渡せる指定を同じ画面で比較します。**試算専用です。親や子の設定を変更せず、モデル・子Agent・レビュー・Workflow を起動しません。**

## 操作例

DSH Web 0.3.0-rc.1 のテスト用プロファイルで、このディレクトリのパッケージ `dsh-tobkiri-model-inheritance` を同名の bundle として有効にします。公式 `standard` プリセットで、処理が止まっている会話を開いてください。導入例は [Web 試験](test/web.mjs) の `prepare()` です。既定プロファイルへの追加はありません。

1. 親が alpha のとき `/modelinherit start`。この時点を**比較開始時**とします。会話や実際の Workflow の開始時刻を推測する機能ではありません。
2. 親が beta のとき `/modelinherit fix`。この選択と明示的な思考設定を**固定候補**にします。思考を固定せずモデル既定を希望するなら `/modelinherit fix default` を使います。
3. 親が gamma に変わったら `/modelinherit show` を実行し、結果行を開きます。**呼出時に継承＝gamma、明示固定＝beta、開始時固定＝alpha** を同時に比べられます。親の変更は本人が通常のモデル選択で行うもので、試算後もその選択が維持されます。診断のための送信は不要です。
4. `/modelinherit clear` で比較を破棄します。新しい `start` でも上書きされます。

`show` の結果は表示された連番（seq）時点の試算です。たとえば alpha への要求後、親を gamma に切り替えただけなら、[次の選択](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent/src/model-selection.ts#L106-L121) は gamma でも、記録された要求ヘッダーは alpha のままです。前の結果行は自動更新されません。選択後にもう一度 `show` で確認してください。照合中に選択・連番・登録世代が変わったり、前回の比較より連番が戻ったりした場合は比較を破棄します。

思考の「指定なし・既定値未確認」は、思考レベルを渡さないという意味です。[既定値がないモデルもある](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm/src/index.ts#L914-L935)ため、補完されたとはみなしません。ヘッダーでは実際に記録された値と[補完の印](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm/src/index.ts#L975-L982)が両方そろった場合だけ補完と表示します。印だけの場合や経路が欠けた場合はレビュー例を「根拠なし」とします。入力が一致しても、子の既定・Workflow が維持した親の思考指定・レビューのヘッダーはそれぞれ別の由来です。実際に使われたモデルや思考設定を確定したものではありません。

## 照合する規則

| 公式の境界 | 入力の違い |
|---|---|
| [ローカルの子](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/subagent/subagent/src/child-agent.ts#L64-L112) | 生成時の親の次回選択を取得。親が後から変更されても、既存の子を追従させません。 |
| [Web 標準の subagent ツール](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/subagent/tool-subagent/src/index.ts#L295-L320) | 継承では子の既定ルートが親より優先。固定・開始時固定は明示指定として [現在の許可リスト](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/subagent/tool-subagent/src/model-selection.ts#L111-L168) と照合します。設定無効時は親と同じ provider/model のみ。明示指定で思考を省くと、同じモデルでも親の思考指定を消します。 |
| [PTC Workflow](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/workflow/workflow-ptc/src/host.ts#L214-L234) | 子ごとに親と任意の経路を渡します。任意の思考指定は渡せません。同じ経路なら親の明示した思考が残り、異なる経路なら未指定になります。フェーズの説明だけでは固定されません。 |
| [実験版 Auto review](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/auto-review/src/index.ts#L671-L698) | [対象要求のヘッダー](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/auto-review/src/index.ts#L411-L422) の経路で、思考設定は引き渡しません。試算には直近の親要求を例として使います。レビューが有効だった、実行したという意味ではありません。 |

### 対象と限界

- [公式 Web standard の標準構成](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/bundle/web-app/presets/standard.patch.yml#L88-L113) を比較基準にします。子ツールに別の既定がある構成、独自ロール、fork、外部実行先の再現は対象外です。プリセット ID だけでは同名の編集版と標準版を区別できません。子プロバイダーの既定、継承元の履歴、対象外のプリセットなどを検知した場合は照合しません。
- [登録中の提供元](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/llm/llm/src/index.ts#L461-L468) と子の設定をローカルで読みます。提供元未登録、明示選択の許可外、思考指定の不一致、根拠不足を区別します。「指定値と同じ」は技術的に入力値が一致するだけで、利用許可ではありません。利用不可の代わりに別モデルを提案・選択しません。
- モデル一覧や認証情報の取得、アダプターへの照会はしません。モデル自体の対応・利用可否、登録内部の版や資格情報の状態は未確認です。`llm/adapters-updated` や `tools/change` の通知で同名の再登録を含め比較を失効させます。通知されない変更は検出できません。
- 比較は同じ Agent・会話内で 10 分間のみ有効です。アプリ再起動後には使えません。入力引数を記録せず、[標準のコマンド結果](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/interaction/commands/src/index.ts#L371-L388) には表示した provider/model、思考設定、連番、比較理由が残ります。`clear` はこの履歴を消しません。本文・ツール引数・認証情報には触れません。
- 実際の 3 経路を共通の呼び出しへ変更したり、各実行で確定したモデルや思考設定を記録したりする機能はありません。[Issue #78](https://github.com/harupipipipi/DSH-tobkiri/issues/78) は未完了です。

## 再現

Node 24 で `npm test` は外部依存なしです。境界・Web 試験は公式 DSH 0.3.0-rc.1 の展開済み依存一式（`@deepseek-ai/cordis`、`@deepseek-ai/dsh-{llm,subagent,tool-subagent,workflow-ptc,experimental-auto-review,permission-presets}`）を、テストファイルの上位ディレクトリから解決できる環境で実行してください。Web 試験にはローカルの Chromium も必要です。

```sh
npm ci --legacy-peer-deps --ignore-scripts --no-audit --no-fund
npm test
npm run test:boundaries
npm run test:web -- /path/to/dsh/lib/bin.js /path/to/chromium
```

- [境界試験](test/boundaries.mjs) は公式パッケージの関数に合成の受け口を接続し、子の生成要求・Workflow ホストの引き渡し・Auto review の要求・アダプターの思考検証を確認します。実際の子やゲストプロセス、ツール本体を起動せず、権限変更はありません。
- [Web 試験](test/web.mjs) は使い捨てのプロファイルだけで、本人操作に相当する親モデル変更と診断を行い、終了後の JSONL も公式 API で再読します。外部事業者、実認証・課金、Tauri は対象外です。
