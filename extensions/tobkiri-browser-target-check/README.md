# ブラウザーの対象比較（接続前の条件整理）

**接続・許可・一時停止・失効を行う機能ではありません。** [#116](https://github.com/harupipipipi/DSH-tobkiri/issues/116) のうち、使いたいサイトと方式を事前に絞るための任意の DSH Web パネルです。比較する公式方式には、指定サイトだけへのアクセスを強制し、停止・失効を確約する共通契約がありません。[#30](https://github.com/harupipipipi/DSH-tobkiri/issues/30) のプロファイルや拡張の権限宣言は扱いません。

## 使い方

このディレクトリでビルドします。最後のコマンドのみ DSH の指定プロファイルにこの Web パネルを追加します。ブラウザーのプロバイダーや許可設定は追加しません。

```sh
npm ci --ignore-scripts
npm test
npm run build
dsh plugin --profile web add "file:$PWD"
```

[ローカルの owner 画面](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/remote-access/README.md#L48) でサイドバーから「ブラウザーの対象比較」を開きます。表示には初期画面が owner かつ loopback 接続であることが必要です。ブラウザーへの許可を意味しません。

1. 方式、既存ログインの要否、想定の端末、必要な止め方を選びます。何も選択されていない状態から始めます。
2. 基準にしたい HTTPS オリジンを 1 件、予定している利用先を 1～8 件入力し、「入力した条件を比較」を押します。管理用の接続 URL や秘密、ページ本文の入力は不要です。
3. たとえば基準を `https://docs.example.invalid` とすると、次のように扱います。

| 候補 | 判断 |
| --- | --- |
| `https://docs.example.invalid:443` | 同じオリジン。実際に制限できることは意味しない |
| `https://docs.example.invalid:8443` | ポート違い |
| `https://sub.docs.example.invalid` | 子ドメイン。基準には含めない |
| `https://other.invalid` | 別ホスト |

「範囲外の行を入力欄から外す」は **画面内の入力だけ** を狭めます。基準を自動変更せず、再比較するまで前の結果を消します。たとえば「既存ブラウザー」と「今のログインを使いたくない」の組合せでは、範囲外の行を全部除いても、方式を見直すよう表示します。新規隔離を選ぶと、既存ログインを引き継げないことや、会話の実行環境の破棄とターン終了の違いを確認できます。

この画面は入力を送信・永続保存しません。端末・設定・現在の接続・資格情報・タブ・Cookie・サイトを調べません。入力と結果は「入力と結果を消す」、アンマウントまたは DSH 接続リセットで破棄します。取り外しは `dsh plugin --profile web remove tobkiri-browser-target-check` です。

## 判定の境界

- [オリジンの一致](https://www.rfc-editor.org/rfc/rfc6454#section-5) は方式・ホスト・ポートの一致で比較します。[HTTPS の既定ポート](https://url.spec.whatwg.org/#default-port) は 443。ASCII の複数ラベルのドメインと通常のポートだけに絞り、末尾の単独 `/` 以外のパス、クエリー、認証情報、フラグメント、ワイルドカード、IP、IDN などは比較しません。DNS 解決・転送追跡や公私ネットワークの判定、許可リストの適用ではありません。
- [公式の方式と所有権](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/docs/subsystems/browser-use.md#L15-L35) はプロバイダー名と、動いている会話ごとの資源を扱います。[Playwright](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/browser-use-playwright-mcp/README.md#L26-L46) と [DevTools](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/browser-use-chrome-devtools-mcp/README.md#L26-L46) の既存ブラウザー接続は、同一プロバイダー内で排他的でも外部ブラウザーを閉じません。サイトやタブに限定された許可ではありません。
- [MCP の開始時点と再接続](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/browser-use-runtime/src/mcp.ts#L179-L226)：会話の作成・再開時に初期化します。自動再接続なしでも、新たな起動で接続を試み得ます。[接続時刻](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/mcp/mcp-client/src/types.ts#L28-L59) は初期同期の完了時刻であり、サイトの最終接触時刻ではありません。通信の終了確認も、外部の資格情報の失効確認とは異なります。
- [Stagehand の初回利用](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/browser-use-stagehand-native/README.md#L43-L57) と [取消時の制約](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/browser-use-stagehand-native/README.md#L152-L160) では、別のモデルへの推論と操作が取消待ち中も継続し得ます。[Computer Use のアプリ許可](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/cua/README.md#L93-L95) はサイト許可ではなく、記憶した選択の解除は既存アクセスの即時停止ではありません。

移行元：[対象の照合 #954](https://github.com/harupipipipi/tobkiri/issues/954)、[サイト範囲・停止 #955](https://github.com/harupipipipi/tobkiri/issues/955)、[状態・再試行 #956](https://github.com/harupipipipi/tobkiri/issues/956)、[資格情報 #997](https://github.com/harupipipipi/tobkiri/issues/997)、[ツールバー #932](https://github.com/harupipipipi/tobkiri/issues/932)。実機の対象確認と接続、最終接触時刻や実効範囲の表示、許可版の照合、失効・期限切れ・一時停止・再開・再試行の制御は未実装です。設定保存やローカル比較を接続成功として表示しません。

## 合成テスト

Node 24.24.0、公式ソース `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`、公式 DSH 0.3.0-rc.1 の展開済み依存、テスト用 Chromium が対象です。上記のビルド後に実行します。

```sh
export DSH_SOURCE=/path/to/deepseek-harness
export DSH_MODULES=/path/to/dsh-install/node_modules
export CHROMIUM=/path/to/test-chromium
npm run test:official
npm run test:ui
```

- `npm test`：合成オリジンの比較、形式違反、件数、除外、方式と必要条件の組合せ全 180 通りなど。
- `test:official`：公式 5 ファイルの SHA-256 を照合し、実装の `mountSessionMcp`、`SessionResources`、`McpStatusCell` 等を使用。会話・作業ディレクトリ・ツールの終端・MCP クライアントは閉じたテスト用です。初期化待ち、占有中の別会話、起動失敗、元の所有者の失効、同じ ID の新規起動、接続状態と終了確認の違いを検証します。子プロセスやブラウザーを起動しません。
- `test:ui`：公式 ClientModuleSystem と SlotCore でビルド済みパネルを読み込み、独立したオフライン Chromium で合成の入力・縮小・再比較・消去を確認します。DSH の接続・初期権限とスロットへの橋渡しは代替です。公式 Web サーバー全体、実ブラウザーへの接続や実アカウント、デスクトップの検証ではありません。
