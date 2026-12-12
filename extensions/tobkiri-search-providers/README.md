# 専用の検索 API（DSH Web・任意導入）

[Issue #31](https://github.com/harupipipipi/DSH-tobkiri/issues/31) の Brave Search と Tavily を公式 WebProvider として登録し、ローカル所有者が送信ごとに条件を確認する画面を追加します。**インストールだけでは外部送信しません。** 検索語は外部に送られ、利用料が発生し得ます。実 API・課金・実キーでの動作は未検証です。

## 導入と許可

Node.js 24、公式 DSH 0.3.0-rc.1 のローカル Web で、このディレクトリから導入します。公式の peer 2件は DSH が供給します。

```sh
npm ci --ignore-scripts --legacy-peer-deps
npm run build
npm test
dsh plugin --profile web add "link:$PWD"
```

1. 両社を確認画面で使う場合の例です。対象プロファイルの `cordis.patch.yml` の配列に次の行を追加し、Web を再起動します。使う会社だけを `allow` に指定し、単独なら `pair` は省きます。未設定の許可一覧は空です。
2. DSH の公式 [Credentials](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/credentials/credentials/README.md) で操作できる、下表の名前に既に設定されたキーだけを使います。プロバイダーには対応する固定の参照以外を指定できません。既存の管理ストア（`source: file`）以外、環境・プロジェクト由来の値、未設定・読取不能なら送信しません。この拡張はキー設定・保存・削除 UI を追加しません。公式ストアがホーム単位で共有される場合、別プロファイルのキー分離を保証しません。
3. 標準の Web 検索設定で「Brave Search · Tobkiri」または「Tavily · Tobkiri」を**明示的に選択**し、保存。自動選択や環境指定だけではこの拡張を使えません。サイドバーの「検索 API」から状態を更新します。

```yaml
- id: tobkiri-search-providers
  config:
    allow: [brave, tavily]
    dailyLimit: 8
    pair: true
```

**標準検索との違い：** 上の設定は確認画面専用です。この状態で専用プロバイダーを標準に固定すると、通常の `web_search` はキーがあっても使えません。通常の呼び出しも許可する場合だけ、別途 `config` に `standard: brave` または `standard: tavily` を指定します。この設定は**毎回の画面確認を伴わない単独送信の許可**です。標準の設定で選択中の会社と一致した場合のみ通常呼び出しが有効です。複数の検索語を発行する既存ツールでは、各語が別々の試行になります。標準ルートでは既存の会話記録・モデルへの結果の受渡しが通常どおり行われます。

解除するには標準検索設定を以前の選択へ戻し、上のプロファイル設定行を外し、`dsh plugin --profile web remove tobkiri-search-providers` でパッケージを外して再起動します。既存キーや回数の記録は消しません。

## 検索条件と出典

| このアダプターの対象 | HTTPS 固定 POST・専用参照 | 使える条件 |
| --- | --- | --- |
| [Brave Web Search](https://api-dashboard.search.brave.com/api-reference/web/search/post) | `https://api.search.brave.com/res/v1/web/search` / `TOBKIRI_BRAVE_SEARCH_API_KEY` | ページの日付範囲、地域 JP・US・全世界。SafeSearch strict。ドメイン条件には非対応。 |
| [Tavily Search](https://docs.tavily.com/documentation/api-reference/endpoint/search) | `https://api.tavily.com/search` / `TOBKIRI_TAVILY_SEARCH_API_KEY` | 推定公開日の範囲、対象・除外ドメイン各1つ。basic・safe_search 有効。地域の優先表示を地域制限とは見なさないため地域指定には非対応。 |

- 日付は開始日と終了日を両方指定します。Brave は最終更新を含み得るページ日付、Tavily は日付不明を除外した推定公開日で、同じ日付の境界・意味を保証しません。ドメインはホスト名のみ、小文字の ASCII で指定し、配下のサブドメインを含みます。無効な日付、未対応の条件、片方でしか満たせない条件を伴う2社指定は**送信前に拒否**します。
- 検索語は文字・数字・空白・一部の句読点で240文字、60語まで。機密らしい文字列は一部拒否しますが、機密判定は完全ではありません。秘密情報を入力しないでください。
- 結果は各社に1～10件を要求し、合計も同じ上限で重複 URL を除きます。採用した最初の取得元、見出しと HTTPS URL のみ表示。URL のクエリ・認証情報・一部の不明な形式は除きます。内容や最終到達先は検証しません。出典を開いたり取得したりせず、本文・要約・エラー原文は取り込みません。

## 本人確認・順序・上限

「送信内容を確認」の時点ではローカル検証だけです。検索語、送信先と順序、発動条件、件数を確認して別のボタンで承認します。本人の操作を受けるのは同一オリジン、ループバック、認証済み owner のみです。確認は同じ Peer で60秒、1回限り。検索設定の版、キー更新通知、プロファイルの再起動で失効します。

- 既定の「1社のみ」では失敗しても追送しません。
- 「429 応答時だけ次へ」は、最初の会社が HTTP 429 を返した場合だけ、明示した次の会社へ同じ条件で送ります。0件・少数・HTTP 5xx・リダイレクト・時間切れ・到達不明では代替しません。
- 「正常応答後にもう1社にも送信」は代替とは別に選ぶ2社照会です。最初の応答が正常なら、件数にかかわらず承認した2社目にも送ります。後から失敗しても最初の出典を残します。
- いずれも発動条件より上限が優先です。1依頼1～2回、プロファイル1日1～100回（未設定時1回、UTC）。送信直前に SQLite で枠を確保し、不明な結果も払い戻しません。回数だけの上限であり、金額や事業者の残クレジットではありません。429 を含め、応答があっても処理・請求の有無は断定しません。リダイレクト不可、1送信6.5秒・全体15秒、JSON 応答256 KiB まで。
- この拡張が永続化するのはプロファイル内 `.tobkiri-search-providers/attempts.sqlite` の日付・回数・設定上限のみです。専用画面での検索語・結果は記憶域に保存しません。画面の登録・専用キー設定・直近の試行は別の事実です。5分以上前の試行結果を古いと表示し、自動の接続試験は行いません。

## 契約と検証範囲

公式 [WebSearchRequest](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/web/web/src/types.ts#L27-L46) は検索語・件数・モデル経路だけで、[選択は呼び出し時](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/web/web/src/index.ts#L207-L241) です。専用画面では承認後の再解決を避けるため、同じアダプターを固定した順で呼びます。標準経路は単独のみ。既存ツールの選択・承認・プロンプト、別拡張の検索ホーム、LLM 設定は変更しません。

```sh
DSH_MODULES=/absolute/path/to/node_modules npm run test:official
DSH_MODULES=/absolute/path/to/node_modules CHROMIUM=/absolute/path/to/chromium npm run test:web
```

- `npm test`：条件・固定先・失効・競合・回数・部分結果・非公開情報。外部送信は最終 fetch を記録用の合成応答に置換。
- `test:official`：公式 Cordis と WebRuntime 0.3.0-rc.1、実プラグイン登録・通常の `ctx.web.search`、合成の設定と資格情報、実通信なし。
- `test:web`：同版の公式 CLI と Chromium、使い捨て HOME のみ。公式管理ストアに無効な合成識別子を準備し、固定 POST はメモリ内で応答。確認・取消、併用と429代替、再起動後の残量、幅390px、外向き通信の禁止を検証。
- 未検証：実業者への通信・認証・請求・規約上の利用可否、実 Agent・実モデル、Desktop、オンライン導入。元の [#1259](https://github.com/harupipipipi/tobkiri/issues/1259) 全体（多数のサービスや縦断検索・課金管理）を満たすものではありません。
