# 署名付き拡張更新のローカル事前点検（#104・試作）

**更新物を導入する前に、手元のファイルが、別経路で信頼した第三者の公開鍵と指定版に一致するか**を調べる読み取り専用 CLI です。外部依存はなく、Node.js の Ed25519 と SHA-256 を使います。検証のために候補のコード・パッチ・ビルドスクリプトは実行しません。インストール、公開、承認、権限変更、自動更新、復旧の機能はありません。

これは DSH の標準配布形式ではなく、下記 v1 契約への対応を発行者と利用者が事前に決めた場合に使う限定版です。実在の配布元による採用は未確認です。公式 DSH・Desktop・Tobkiri 本体用の鍵を同梱せず、第三者の鍵でこれらを承認しません。旧 [Tobkiri の更新方式](https://github.com/harupipipipi/tobkiri/blob/0748d98ec9023ff9d2375cbb63e2c34a73a622dc/rumi_ai_1_10/core_runtime/update/trust.py#L31-L51) の鍵ストアや署名済み index を読みません。

## 点検の流れ

1. **候補の配布物とは独立した、本人が信頼する経路**で、対象の発行者・拡張 ID・最新の公開鍵ポリシーと、そのファイル全体の SHA-256 を確認します。候補と同じ場所の鍵やハッシュを、そのまま信用しないでください。別経路で確認できなければ実行しません。
2. 手元の旧版と、採用を検討する新版を確認します。CLI は実際に導入済みの版やプロファイルを調べません。
3. ローカルディスク上のポリシー、更新 manifest、切り離した署名、圧縮物の 4 ファイルだけを明示します。例（このディレクトリで実行、`$PIN` は上で独立確認したポリシーの SHA-256、小文字 64 桁）：

```sh
node verify.mjs --id @paper-lab/quiet-card --from 1.1.9 --to 1.2.0 \
  --policy owner.policy.json --pin "$PIN" --manifest package.release.json \
  --signature package.sig --bundle package.tgz
```

4. JSON の `status` を確認します。**`verified-local-only`** はその時の指定バイト列と信頼条件が一致したという意味です。表示した発行者・名前・対象版・鍵 ID・ファイル SHA-256 とサイズを照合してください。鍵の所有者本人、拡張の安全性、権限、依存関係、実行可能性の認定ではありません。
5. `rejected` または `cancelled` なら採用を止め、原因を確認してください。Ctrl-C で中止できます。エラー時は拒否理由のみでパスや入力本文を出力しません。終了値は一致 0、拒否 1、引数不正 2、検出した取消 130 です。

成功時の `checkedAt` は、入力の再確認後に有効期間を最後に照合した端末時計の UNIX 秒です。ポリシーは `policyNotBefore` 以上・`policyNotAfter` 未満、更新情報は `releaseIssuedAt` 以上・`releaseExpiresAt` 未満です。これはその時点の記録であり、期限までの安全性や失効情報の鮮度を保証しません。`from` は指定値、`to` は照合した対象版、`declaredDsh` は対応の宣言です。`bytes` と `sha256` は手元で読んだ圧縮物全体に対する値です。

`installed`、`enabled`、`approvalGranted`、`autoUpdate` は、この点検ではそれらの操作を行わなかったことを示します。現在のプロファイル状態を調査した結果ではありません。検証後に別のファイルへ差し替えたり、同名・同版をレジストリで解決し直したりした場合には、**今回の照合結果は適用できません**。確認後の操作にも通常の導入・ビルド承認を要します。

## v1 データ契約

ポリシーと manifest は UTF-8・BOM なし。以下の欄だけを記載順の JSON オブジェクトにして `JSON.stringify(object) + "\n"` のバイト列にします。重複、不明欄、別順序、余分な空白、異なる数値表現を拒否します。時刻は UTC の UNIX 秒整数、開始を含み終了を含みません。実際の固定バイト例は [合成の公開ベクトル](test/preflight.test.mjs) を参照してください。テスト鍵は信頼ポリシーに使わないでください。

### 利用者側で固定するポリシー（`*.policy.json`、最大 4 KiB）

1. `format`: `tobkiri-extension-trust/1`
2. `area`: `third-party` のみ
3. `publisher`: 名前のスコープ（例 `paper-lab`）
4. `extension`: 完全なスコープ付き ID（例 `@paper-lab/quiet-card`）
5. `publicKey`: Ed25519 公開鍵の raw 32 バイトを標準 Base64 で表したもの。鍵は 1 個のみ。秘密鍵の入力はありません。
6. `notBefore`、`notAfter`: 信頼期間。最長 30 日。
7. `revoked`: 真偽値。true なら鍵を拒否。
8. `withdrawn`: 取り下げた版の文字列配列、重複なし・最大 64 個。

任意の追加ルート、他発行者への委譲、名前のエイリアス、署名欄からの鍵の自動取得はありません。発行者は小文字英数字と単語をつなぐハイフンで 39 字まで、拡張名は同様に 80 字まで。公式・本体用の予約領域は対象外です。発行者スコープを公開レジストリで照会しません。**オフラインなので失効情報の鮮度は自動確認できません**。鍵の失効、版の取下げ、鍵交代を反映するには最新のポリシーとピンを独立経路で再確認してください。有効期間中の旧ピン再利用や端末時計の誤りは検出できません。

### 発行者の manifest（`*.release.json`、最大 2 KiB）と署名

1. `format`: `tobkiri-extension-update/1`
2. `area`、`publisher`、`extension`: ポリシーと同一
3. `version`: 指定した `--to` と同一。旧版・新版とも通常版 `X.Y.Z` のみ、各要素は 8 桁までで冗長な 0 なし。旧版より大きいこと。
4. `dsh`: 文字列 `0.3.0-rc.1` のみ
5. `keyId`: 上の raw 公開鍵 32 バイトの SHA-256、小文字 64 桁
6. `issuedAt`、`expiresAt`: 有効期間。信頼期間内、最長 7 日。
7. `artifact`: `npm-tgz`
8. `bytes`、`sha256`: 圧縮物全体のバイト数と SHA-256（小文字 64 桁）

署名対象は ASCII の `DSH-tobkiri/extension-preflight/v1`、NUL 1 バイト、末尾 LF を含む manifest の正確なバイト列をこの順で連結したものです。`*.sig` はこの対象に対する Ed25519 の生署名 64 バイトです。ダイジェストだけを別途署名したものや、別用途の署名には対応しません。

### ローカル候補（`*.tgz`）

署名確認後に読み、サイズ・SHA-256 を照合してからメモリ内で限定的に調べます。ディスクへの展開はありません。対応は gzip 圧縮 USTAR（圧縮 4 MiB、非圧縮 8 MiB、通常ファイル 256 件まで）。`package/` 配下の短い ASCII パスのみで、拡張ヘッダ・リンク・重複パス・ディレクトリ項目は扱いません。一般の npm アーカイブすべてに対応するものではありません。

`package/package.json` は 32 KiB 以下で、UTF-8 のコンパクト表記またはスペース 2 個のインデント、末尾 LF 任意。上の名前・版、[公式メタデータ](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/util/package-manifest/README.md#L45-L56) の `engines.dsh` の完全一致、`dsh.manifestVersion: 1`、`dsh.bundle.patch` が `./cordis.patch.yml` または `cordis.patch.yml`、対応する空ではないファイル（128 KiB 以下）の存在を確認します。プラットフォーム限定・複数パッチ・版範囲等は扱いません。ファイル内容が安全とは判定しません。

通常ファイルのみに対応し、パスのリンク、ハードリンク、URL、`..` を含むパスや処理中の入力変化を拒否します。端末上の任意の他プロセスによる置換を防ぐファイルロックではありません。信頼できるローカルの入力ディレクトリだけを使ってください。

## 適用しない理由と検証

公式の [Plugin Manager](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/boot/plugin-manager/README.md#L56-L62) は名前・版等からインストール対象を解決し直し、[公開・有効化で失敗しても導入済みファイルが残る場合](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/boot/plugin-manager/README.md#L200-L213) があります。ここで点検したバイト列だけの適用と旧版復元を保証する契約ではないため、導入処理や自動更新には接続しません。#33 の複数版管理、#56 のプロファイル移入とも独立しています。

```sh
node --test test/preflight.test.mjs
# 既に用意した独立 npm 環境の公式 app-boot 0.3.0-rc.1 との比較を含める場合
DSH_RUNTIME=/path/to/prefix node --test test/*.test.mjs
```

実行確認は Linux / Node 24.24.0。ファイル点検は Linux と macOS 用で macOS は未検証です。テストは一時ディレクトリの無処理パッチ、合成鍵、固定の公開署名ベクトルのみ。既存のプロファイルや実際の配布鍵は使いません。
