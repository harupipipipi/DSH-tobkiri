# 拡張の権限比較（Manifest V3、読取専用）

[DSH-tobkiri #30](https://github.com/harupipipipi/DSH-tobkiri/issues/30) / [移行元 #1508](https://github.com/harupipipipi/tobkiri/pull/1508) のうち、**候補の宣言を自分で確認する部分だけ**の任意の DSH Web パネルです。たとえば、以前は任意だった `tabs` が必須になったり、対象が一つのサイトからワイルドカードに変わったりした箇所を探せます。承認画面でも、Chrome の検証器でもありません。

## 利用

次はこの DSH 用パネルの導入例です。最後のコマンドのみ、指定した DSH プロファイルを変更します。Chrome 拡張の導入操作はありません。

```sh
npm ci --ignore-scripts
npm test
npm run build
dsh plugin --profile web add "file:$PWD"
```

1. ローカル DSH Web のサイドバーで「拡張の権限比較」を開きます。[初期画面が owner](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/remote-access/README.md#L48) かつ loopback のときだけ表示します。これは表示条件であり、ブラウザーの認可ではありません。
2. **候補版**に、確認用に用意した `manifest.json` を 1 つ選びます。任意で **比較元** にも 1 つ選びます。フォルダー、拡張の本体、ブラウザーのプロファイル、アーカイブは不要です。
3. **宣言を確認** で初めてファイルの内容を読みます。表示したい情報以外のデータを含むファイルは選ばないでください。選択と結果はメモリ上だけに置き、このパネルから送信・永続保存しません。**選択と結果を消す**、選び直し、画面のアンマウント、接続リセットで古い結果を破棄します。リセット後は再読み込みが必要です。

このパネルの取り外しは `dsh plugin --profile web remove tobkiri-browser-permission-review` です。

## 読み方と限界

- 原本の SHA-256 は **選択した manifest.json のバイト列だけ** です。空白だけの差でも変わります。[版番号](https://developer.chrome.com/docs/extensions/reference/manifest/version) の数値比較と分けて表示します。[最小 Chrome 版](https://developer.chrome.com/docs/extensions/reference/manifest/minimum-chrome-version) は宣言の表示のみです。名称・版は自己申告です。同じ拡張、配布元、署名、本体、互換性、実行時の安全性を保証しません。
- [必須・任意](https://developer.chrome.com/docs/extensions/develop/concepts/declare-permissions) を区別し、[API 名](https://developer.chrome.com/docs/extensions/reference/permissions-list) の一部に説明を付けます。任意から必須への追加は同じ表示値が比較元の任意にのみあった場合に示します。未評価の API はこの強調から外します。
- [ホスト権限](https://developer.chrome.com/docs/extensions/develop/concepts/match-patterns) のパスは制限にならないため `/*` にそろえます。ポート未指定は全ポートです。[自動挿入](https://developer.chrome.com/docs/extensions/reference/manifest/content-scripts) は別に、パス・除外・フレーム・タイミング・実行環境・JS/CSS の件数を組ごとに表示します。宣言の並び順、スクリプトの中身や実行順、個々のファイル名は比較しません。動的な付与・拒否・権限の包含関係や実際のアクセスは推定しません。
- 名前・API 名には一部非表示の文字があります。未対応 API・宣言や外部接続元、公開リソース、OAuth、通信規則は未評価と示します。バックグラウンドはサービスワーカーの宣言有無のみ。アイコン・表示用メタデータ・アクションの内部などは評価しません。
- 1 ファイル 1～65,536 バイト、UTF-8 の厳密な JSON、入れ子 12 段まで、比較する配列ごとに 64 項目までです。重複キー、形式違い、対象外の URL パターン、Web Crypto が使えない場合は結果を出しません。英数字中心の HTTP(S)・ワイルドカード・限定的な file・`<all_urls>` に絞っています。Chrome が扱う全パターンや全バージョンの仕様を再現するものではありません。

## なぜプロファイルを開かないか

公式 `bb6cdc38` の [BrowserUseRegistry](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/browser-use/browser-use/src/index.ts#L15-L43) はプロバイダー名を排他的に登録し、[SessionResources](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/browser-use-runtime/src/index.ts#L75-L105) の所有者はその時点の Agent です。再開した同じ会話 ID への所有権の移譲ではありません。

[Playwright](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/browser-use-playwright-mcp/src/index.ts#L35-L42) と [Chrome DevTools](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/browser-use-chrome-devtools-mcp/src/index.ts#L28-L36) の隔離起動・既存接続、[Stagehand の一時プロファイル](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/browser-use-stagehand-native/src/launch.ts#L24-L35)、[サイドバーの復元](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-sidebar-browser/README.md#L108-L110)、[Computer Use のアプリ許可](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/cua/README.md#L93-L95) は、特定の永続プロファイル・正確な拡張本体の版・ホストや権限に同意を束縛する契約ではありません。

独立した 2 プロファイルの作成・排他・停止・再起動後の復元、実物の拡張ごとの有効化前同意・更新時の再確認・無効化は **未実装** です。[既存ブラウザーへの接続 #116](https://github.com/harupipipipi/DSH-tobkiri/issues/116) とは別です。プロバイダー、ツール、接続、ホスト側 API、ファイル探索、許可規則は追加しません。

## 合成テスト

Node 24.24.0、信頼できる公式ソース `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`、公式 0.3.0-rc.1 の展開済み依存、テスト用 Chromium が対象です。先に上記のビルドまでを実行します。

```sh
export DSH_SOURCE=/path/to/deepseek-harness
export DSH_MODULES=/path/to/dsh-install/node_modules
export CHROMIUM=/path/to/test-chromium
npm run test:official
npm run test:ui
```

- `npm test`：合成 File のみ。原本ハッシュ、版の前後関係、必須化・ホスト範囲・自動挿入条件、未評価、重複キー、上限、読み取り失敗を確認します。
- `test:official`：公式ソース 3 ファイルをハッシュ照合し、Cordis 4.2.0 と dsh-error 0.3.0-rc.1 を使用します。合成ハンドルでプロバイダーの排他と同一会話 ID の再開時の所有権を検証します。ブラウザー自体は起動しません。
- `test:ui`：ビルド済みパネルを公式 ClientModuleSystem と SlotCore で読み込み、使い捨て・オフラインの Chromium でテストします。合成データのみ。接続情報と初期権限、スロットへの橋渡しはテスト用です。公式 Web サーバー全体、個人用ブラウザー、実拡張、実際の同意や権限付与、デスクトップ版は未検証です。
