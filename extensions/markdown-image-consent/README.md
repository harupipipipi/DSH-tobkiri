# 会話に含まれる外部画像を、確認してから読み込む

DSH Web 0.3.0-rc.1 の**試験用プロファイル**向けです。通常のデスクトップ起動や既存プロファイルには導入されません。

画像ごとに出所と代替テキストを表示します。「URLを確認」ではクエリを含む送信先の確認・コピーだけができます。「この画像を読み込む」を選ぶと、その1件のみブラウザから取得します。同一 URL の別の画像は未読込のままです。読込失敗時も自動再試行はしません。

- 「中止」「非表示に戻す」、表示部品の破棄、タブ非表示、ページ離脱で処理を中止し、一時画像を破棄します。送信済みの要求は取り消せません。読込許可を保存しません。
- 認可済み添付、ローカルファイルの解決、通常のリンクは DSH に任せます。リンクになっている外部画像だけは、外側のリンクを代替テキストに残し、読み込み操作をリンクの外に出します。
- この拡張は会話・入力・画像 URL の履歴を収集せず、Host フェッチ、ログ、永続キャッシュを追加しません。元の Markdown は引き続き DSH の履歴に含まれます。URL をコピーした場合は OS のクリップボードに残ります。

## 明示的に試す

前提: Node.js 24 と、信頼できる公式 npm 配布版の `@deepseek-ai/dsh@0.3.0-rc.1` 一式。ソース版や別のリリースは非対応です。以下をこのディレクトリから実行します。

```sh
DSH_BIN=/absolute/path/to/node_modules/@deepseek-ai/dsh/lib/bin.js
TRIAL="$(mktemp -d)" &&
node build.mjs "$DSH_BIN" "$TRIAL/overlay" &&
(
  cd "$TRIAL" &&
  env -i PATH="$PATH" HOME="$TRIAL" DSH_HOME="$TRIAL/profile" DSH_TELEMETRY_DISABLED=1 \
    node "$DSH_BIN" --profile web --patch "$TRIAL/overlay/consent.patch.yml" \
    --host 127.0.0.1 --port 0 --no-open
)
```

表示された起動 URL は共有しないでください。動作確認だけなら、下記の合成履歴による自動テストを使えば、モデルや外部サーバーに接続する必要はありません。試験後は Ctrl+C でサーバーを止めます。通常起動には影響しません。生成物・試験用プロファイルの保管や破棄は試験者が行います。

### 適用範囲と制限

- [公式 Markdown](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-primitives/src/client/markdown/render.tsx#L681-L717) は外部画像を直接表示します。[画像スロット](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-chat/src/client/chat/AssistantMarkdown.tsx#L112-L136) は添付用で、Markdown 画像の生成前に選択を挟めません。DOM 監視や起動時のグローバルな関数置換は使いません。
- `build.mjs` は公式 CLI・Web 構成・UI 実装のバージョンと SHA-256 を照合し、新規ディレクトリだけに、MIT ライセンスを保持するローカル UI コピーと [DSH の追加パッチ](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/boot/app-boot/README.md#L65-L69) を作ります。元のパッケージ・設定ファイルを上書きしません。実装が一致しない版や既存出力先は拒否します。試験起動時のみ元の ui-primitives 行を無効にし、同じモジュール名でコピーを使います。公式の安定した画像拡張 API ではないため、他の ui-primitives 差替えと併用せず、更新時は再検証が必要です。
- 公式の URL 検証を通る HTTP(S) の直書き画像と参照形式が対象です。専用の会話フックがないため、この試験プロファイルの他の共有 Markdown 表示でも同じ選択が出ます。独自の画像描画を行う他のプラグインまでは保護しません。
- 読み込みは HTTPS の通常ポートに限定。IP リテラル、単一ラベル・既知のローカル名、画面と同じホスト、資格情報付き・長すぎる URL を除外します。ブラウザの CORS が必須で、認証情報・Referer を送らず、リダイレクトと HTTP キャッシュ再利用を許可しません。**DNS 解決結果の隔離や接続先 IP の検証はありません**。明示読込後は、相手に IP アドレス、時刻、Origin、画像 URL の識別子等が伝わり得ます。ネットワーク隔離を必要とする環境向けではありません。
- 取得時間 10 秒、5 MiB、1,200 万画素、各辺 8,192 px まで。形式とヘッダーを確認できる PNG・JPEG・基本形式の WebP のみ。SVG、アニメーション、拡張形式の WebP、CORS 非対応等は表示できません。完全な内容検査やデコーダの隔離ではありません。

## テスト

```sh
node --test test/policy.test.mjs
npm ci --ignore-scripts --no-audit --no-fund
CHROMIUM=/absolute/path/to/chromium
node test/web.mjs "$DSH_BIN" "$CHROMIUM"
```

Web 試験は公式の App Boot、JSONL Session、添付ストア、匿名の Chromium コンテキストを使います。使い捨て履歴をサイドバーから開き、選択前の通信数、添付とローカル画像、URL 確認、キーボード操作、同一 URL、失敗・再試行、中止、撤回後の Blob 解放、セッション切替と再読込を検証します。画像応答はブラウザ内のスタブのみです。テストは非ループバックの要求を禁止し、終了時に専用の一時ディレクトリを破棄します。
