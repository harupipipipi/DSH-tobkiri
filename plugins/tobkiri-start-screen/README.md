# プロファイルごとに起動画面を選ぶ

DSH Web のサイドバーに「起動画面」を追加する任意のバンドルです。「プラグイン」「自動化タスク」はインストール済みの拡張自身が公開する画面です。別のホームを組み立てたり、検索やツールを実行したりはしません。

## 使い方

1. 内容を確認し、必要なローカルプロファイルだけに追加します。例（リポジトリ直下、公式 npm 版 DSH 0.3.0-rc.1 または 0.3.0-rc.3）：

   ```sh
   dsh plugin --profile web add ./plugins/tobkiri-start-screen
   ```
2. Web のサイドバー下部で **起動画面** を開き、表示されたプロファイル名を確認します。希望の画面を選んで **起動画面を保存**。選択しただけでは保存されません。変更は次のページ起動から適用されます。
3. **会話に戻る** は現在の表示だけを通常の会話に戻します。設定は標準のアカウントメニューから開けます。起動画面の指定をやめるには **通常起動（会話）→ 設定を解除** を選びます。

別のプロファイルは DSH の起動時に `--profile` で選びます。このバンドルは他のプロファイルを列挙・起動・変更しません。ブラウザ内のプロファイル切替機能や、デスクトップの起動画面を追加するものではありません。

## 確認と復帰

- 新しい権限、既存設定の初期値変更、外部 URL、スクリプト、コマンドを起動先として受け取りません。選択にかかわらず、画面内でできる操作は各拡張の通常の権限に従います。
- 保存は認証済みのローカル所有者による同一オリジンの操作のみです。現在のプロファイル直下の `.tobkiri-start-screen.json` に拡張 ID、版、画面 ID だけを保存します。ブラウザのポートや端末の共有設定には紐付けません。未設定ならファイルを作りません。古い選択ダイアログや、リンクされた保存先からの変更を拒否します。
- 初期ロード時に [公式の主画面登録](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-layout/src/client/service.ts#L63-L87) とサイドバーの同一 ID の登録を照合します。[登録元と有効な登録](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-renderer/src/client/registry.ts#L417-L440) が一致し、隠れた重複もない場合だけ通常の `selectPanel` で切り替えます。表示名や並び順をキーにはしません。
- 選択先が未導入・無効・版違い・重複の場合や読み込みが間に合わない場合は自動で別の拡張を選びません。通常の UI から再選択または解除してください。起動中の操作を優先し、後から届いた応答で画面を奪いません。Web の初期ロード時の選択であり、ブラウザの最初の描画や Launcher は置換しません。

### 対象の宣言

対象は公式 npm 版 0.3.0-rc.1 と 0.3.0-rc.3 の次の組だけです。公開済みの配布物を版ごとに照合します。公開中の [クライアントグラフ](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/modules/src/index.ts#L742-L768) を基に、Host は拡張の実パッケージ名・版・配布された `lib/client.js` の SHA-256 を、Web はグラフのリビジョンとスロットの登録元を確認します。同じ版名でも配布物のハッシュが異なれば候補にしません。DSH の版を切り替えた場合は古い選択を書き換えず通常の会話に戻り、新しい版の画面は明示的に選び直します。

| 画面 | 拡張 | 主画面とサイドバーの ID |
| --- | --- | --- |
| [プラグイン](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-plugin-manager/src/client/index.ts#L134-L182) | `@deepseek-ai/dsh-client-ui-plugin-manager` | `plugins` |
| [自動化タスク](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-schedule/src/client/index.ts#L222-L254) | `@deepseek-ai/dsh-client-ui-schedule` | `schedules` |

追加や更新時は拡張の `main` と `sidebar.panellist` の宣言を確認し、Host の許可リストとハッシュ、Web の候補、結合テストを一緒に更新してください。任意の右サイドバー項目、拡張のインストールや有効化、検索ホーム自体は対象外です。

## テスト

このディレクトリで `npm test` を実行します。Web 結合テストは Playwright が解決できる環境と、公式 `@deepseek-ai/dsh@0.3.0-rc.1` または `@deepseek-ai/dsh@0.3.0-rc.3` と依存関係を配置済みの独立した npm prefix が必要です。対応を確認する場合は両方の prefix で同じ結合テストを実行します。

```sh
DSH_RUNTIME=/path/to/test-prefix CHROMIUM=/path/to/chromium npm run test:web
```

Node 24.24.0、Playwright 1.62.1、Chromium 152 で確認しました。一時ホーム内の合成プロファイルだけを使用して Web をループバック起動します。異なるポートでの再起動、登録の重複・無効化、再選択と解除、標準設定への復帰、初期応答が遅れた場合の手動操作をテストします。実際のジョブ・外部サービス・モデルには接続しません。
