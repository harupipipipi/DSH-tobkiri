# 同じ表示バンドルの版を Profile ごとに選ぶ

`tobkiri-reading-style` の v1（明色・13px）を **primary** で使いながら、
v2（暗色・19px）を **preview** だけで試すためのローカル CLI です。
選び直すと、公式 DSH の **新しい専用ホーム**に次回起動用 Profile を作ります。
稼働中の Host、通常の DSH ホーム、既存 Profile、Plugin Manager は変更しません。

**対象はコードを含まない表示設定 1 行だけです。** 任意の拡張のインストーラーでも、
稼働中のアプリの切替スイッチでもありません。通常の認可・承認・会話・ユーザー設定を
別版に引き継ぎません。旧版へ戻すときも、新しいホームを明示的に作り直します。

## 操作

POSIX の本人専用ローカルディレクトリで、Node.js 24.22.3 以上の 24 系と公式 npm
`@deepseek-ai/dsh` 0.3.0-rc.1 を使用。依存取得が必要なら、このツールの
ディレクトリで `npm install --ignore-scripts`（この取得はネットワークを使います）。
`npm test` は合成データのみで、Host やモデルを起動しません。

```sh
# tools/dsh-version-lanes から開始
TOOL="$PWD"
mkdir -m 700 "$HOME/reading-review" && cd "$HOME/reading-review"
node "$TOOL/lanes.mjs" init
node "$TOOL/lanes.mjs" retain < "$TOOL/examples/1.0.0.json"
node "$TOOL/lanes.mjs" review primary 1.0.0
```

1. `review` の対象 Profile、前の版、発行元の**自己申告**、2 ファイルの SHA-256、
   設定、前提の候補と選択理由、当該拡張の権限差を確認します。
2. 明示選択は `node "$TOOL/lanes.mjs" select primary 1.0.0 REVIEW_ID`。
   `REVIEW_ID` を直前の `reviewId` に置き換えます。取り消す場合は
   `select` の代わりに `cancel` を指定します。未確定の確認 ID は同じ保管庫の
   追加・選択・取消で無効になります。`selected-for-next-start` は起動成功を意味しません。
3. `node "$TOOL/lanes.mjs" current primary` で、台帳と実ファイル、解決先を再照合します。
   `verified-for-manual-start` だけが手動起動の候補です。終了コード 2・欠落・不一致・
   `unresolved` のときは起動しないでください。別版に自動で戻りません。
4. v2 は `retain` の入力を [2.0.0.json](examples/2.0.0.json) に替えて追加し、
   `review preview 2.0.0` → `select preview 2.0.0 REVIEW_ID` → `current preview`。
   primary で採用するには別途 `review primary 2.0.0` から確認し直します。
   旧版へ戻すときは `review primary 1.0.0` からやり直します。`list` は保管状況のみです。

`list` の `inventory-only` は台帳の記録で、ファイルの存在や反映の確認ではありません。
保管版・選択世代の重複、Profile ごとの版順の矛盾、未解決の前提やスキップ済みの層を含む
選択記録は、チェックサムが一致しても拒否します。書き込み中の `current` は `busy` として
旧版を推奨しません。書き込み完了後に改めて照合してください。どの操作でも `activated` は
`false` で、現在の Web 表示を判定する機能はありません。

### 実際の表示を確認する

この CLI はプロセスを起動しません。公式 Web を明示的に試す場合だけ、同じ作業ディレクトリで
直前に `current` が返した相対 `home` と `profile` を使ってください。
下の例では `run-...` の部分を正確に置き換えます。作業場所は空で `.env` がなく、
第三者や別プロセスが書き換えられないことが前提です。

```sh
RUN="$PWD/.dsh-version-lanes/homes/run-..."
test -d "$RUN/profiles/primary" &&
  env -i PATH="$PATH" HOME="$RUN" DSH_HOME="$RUN" DSH_TELEMETRY_DISABLED=1 \
    node "$TOOL/node_modules/@deepseek-ai/dsh/lib/bin.js" --profile primary --host 127.0.0.1 --port 0 --no-open
```

公式 Web は通常の Host です。認証や外部通信を遮断する機能はこの CLI にはありません。
同じ世代を再起動すれば、そこで変更した公式のユーザー設定がバンドルの既定値に優先し得ます。
起動失敗時に古い Host を止めたり、無断で他の版を起動したりしません。

## 検証する範囲

- 入力は [例](examples/1.0.0.json) と同じ UTF-8 JSON（8 KiB 以下、重複なし、
  空白以外は JSON.stringify の表記）。固定 ID・所有者・DSH 版・peer と
  `ui-theme` の `preference`（light/dark/system）・`fontSize`（10–22 の整数）のみ。
  版は `1.0.0` 形式です。同じ版を違う内容で上書きできません。
  未知の項目、スクリプト、追加権限を拒否します。公開できるタグだけを入力してください。
- 保管するのは再構築した `package.json` と JSON 形式の `cordis.patch.yml` の内容です。
  各 SHA-256 は実際に配置するファイルの UTF-8 バイトに対する値で、入力の空白には依存しません。
  版の SHA-256 は `JSON.stringify({ manifest: manifestHash, patch: patchHash })` に対する値です。
  署名や外部の発行元を検証したことにはなりません。
- `requirements` は一つの候補が要件内のタグの `any` または `all` を満たすか判定し、
  全要件を AND で扱います。固定の Web バンドルと表示拡張だけが候補です。
  明示した `prefer_pack` でバンドルを優先し、曖昧・未解決なら選択できません。
  成否と理由は `requirement_resolution` に表示し、採用時は同じ台帳に記録します。
- [公式の解決順とスキップ動作](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/boot/app-boot/src/profile.ts#L745-L814)
  を考慮し、インストール側の同名パッケージを拾う場合も失敗とします。
  公式の互換性判定、表示スキーマ、`loadProfileDirectory`、`composeEntries` を使用します。
  公式の対象マニフェスト、パッチ群と一部の入口は固定ハッシュと照合し、
  表示行以外が変わらないことを確認してから台帳を置き換えます。
  [Web が挿入・宣言するテーマ](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/boot/app-boot/src/profile.ts#L473-L496)
  は [Loader がそのバンドルを起点に解決](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/boot/app-boot/src/profile-resolution/resolver.ts#L690-L723)
  します。そこでアプリから見た Boot と Web から見たテーマについて、
  `createRequire(...).resolve.paths()` の探索順で最初に見つかるパスの実体を確認します。
  検証したディレクトリと違う場合や、どれを使うか判断できない配置は拒否します。
  同じ実体へのリンクは許容します。これは保守的な事前検査で、Loader の最終的な解決先や
  Web への反映を証明するものではありません。実際には使える配置も拒否し得ます。
  合成結果のテーマ行が無効または重複していれば選択しません。
  [標準の更新と復旧](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/boot/plugin-manager/README.md#L56-L62)
  や互換性の例外は使用しません。

## 保管と制限

`.dsh-version-lanes` は所有者専用です。最大 24 版・全 Profile 合計 64 選択・台帳 1 MiB。
`review` は残り 1 枠で警告します。警告が出ない旧版でこの最後の枠を確認した場合は、
確認 ID を取り直してください。その枠を使い切ると、もう一方の Profile でも
旧版を選び直せません。上限では `store-full`（終了コード 2）となり、確認 ID を発行しません。
保持済みの版と選択は残ります。起動に失敗しても自動で旧版には戻りません。
自動削除はしません。失敗時には未採用の準備用ホームが残る場合があります。
強制終了後の `busy` は、別の書き込みがないことと台帳を確認するまで解除しないでください。
不要な保管庫は全 Host を止め、残すデータを確認してから本人が管理してください。
専用ホームも起動後は私的データを含み得るため共有しないでください。

これは限定版です。任意のパッケージ、署名、既存 Profile への置換、削除時の逆依存、
モデル tier や汎用 Skill/Tool/MCP のカタログ、外部導入、実稼働の監視・自動復旧は対象外です。
ハッシュは改変の検出用で、保管庫もディスクも変更できる相手から守る仕組みではありません。
