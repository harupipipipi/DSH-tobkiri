# 保存済みのモデル一覧を照合する

Node.js 22.19 以降でリポジトリのルートから実行する。依存パッケージのインストール、DSH の起動、API キーは不要。

```sh
node scripts/model-catalog-report.mjs snapshot.json audit-01
```

新しいディレクトリに `report.json` と `report.md` を作る。既存ディレクトリは上書きしない。成功時の終了コード 0 は**レポートの生成成功**を示し、差分がないことや接続が成功したことは保証しない。

これは保存済みデータ専用の比較ツール。実サービスに問い合わせず、利用者の設定や鍵も読み書きしない。最新の一覧が必要な場合だけ、別途 DSH 側で利用者が探索を実行する。[#28](https://github.com/harupipipipi/DSH-tobkiri/issues/28) の取得・保存 UI やページ取得処理はこのコマンドには含まれない。

## 入力例

下記は架空のデータ。動作を試すには `snapshot.json` として保存する。

```json
{
  "catalog": {
    "ok": true,
    "value": {
      "default": { "provider": "demo", "model": "typo" },
      "routableProviders": ["demo"],
      "groups": [{
        "id": "demo",
        "name": "Demo",
        "models": [
          { "id": "fast", "name": "Fast" },
          { "id": "old", "name": "Old" },
          { "id": "private", "name": "Custom" },
          { "id": "short", "name": "Shortcut" }
        ]
      }],
      "failures": []
    }
  },
  "inventories": [{
    "provider": "demo",
    "scope": "route-01",
    "source": "endpoint",
    "checkedAt": "2026-01-01T00:00:00Z",
    "status": "complete",
    "pages": [
      [{ "id": "fast", "contextWindow": 8192 }, { "id": "new" }],
      [{ "id": "fast", "contextWindow": 4096 }]
    ],
    "manual": ["private"],
    "aliases": [{ "id": "short", "target": "fast" }]
  }]
}
```

既定では接続先・プロバイダー・モデルの ID を SHA-256 の先頭 16 桁に置換する。比較は置換前の完全一致で行う。ハッシュは推測できるため、入力やレポートを無条件に公開しない。手元の安全な ID を読む場合だけ `node scripts/model-catalog-report.mjs --local-ids snapshot.json audit-02` を使う。このモードでも接続先はハッシュ化し、表示名・URL・認証ヘッダー・失敗メッセージは出力しない。プロバイダーやモデルの ID 自体にアカウント情報がある場合は使わない。

例の結果は、既定値 `typo` が設定にない（`not_in_catalog`）、`new` が未登録、`old` が提供終了の疑い、`fast` が 2 ページに重複し `contextWindow` に矛盾あり。手動登録と別名は提供終了の判定から除外する。

## 実データを用意する場合

- `catalog` は [デスクトッププラグイン](../plugin/lib/client.js) が読む `remote.session.modelCatalog()` の保存済み成功応答、またはその `value`。設定側は **DSH が一覧に出したルート**であり、設定ファイルそのものではない。最大 64 件のクイック質問用通知は入力にしない。`failures` のプロバイダーは設定の取得失敗として扱う。上位 RPC 全体の失敗は比較に使えない。
- `inventories` はこのツール用の付帯情報。1 スナップショットで 1 ルート（`provider` = グループの `id`）につき 1 件。異なる接続先や取得時点は別の入力にする。`scope` は接続先の仮名、`checkedAt` は確認した UTC 時刻（秒またはミリ秒精度の ISO 8601、末尾 Z）。URL、アカウント情報、鍵、エラー本文は入れない。
- `pages` の各要素は、[DSH のモデル探索](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a55f760398cf93ae3fd9dbd97cb07e90/packages/llm/llm-pi-ai/src/discovery.ts) が返す正規化済み候補の配列。生の HTTP 応答ではない。取得した順に並べる。`source` は接続先の応答なら `endpoint`、インストール済み一覧なら `catalog`。後者は接続を証明しない。
- **全ページの取得を確認できた場合だけ** `status: "complete"` とする。0 件を確認した場合は `pages: [[]]`。上限・次ページあり・範囲不明は `partial`。このツールは元のページ継続情報を検証できない。失敗時は `auth_error`、`timeout`、`network_error`、`rate_limited`、`schema_error` のいずれかとし、取得できたページがなければ `pages: []`。未実行のルートは一覧から省略できる（`not_requested`）。
- 任意の `manual`（登録済みの ID）と `aliases`（登録済みの ID → 探索先の ID）は、設定の事情を知る側が付ける注釈。別名の複数の行き先・多段参照・循環・手動との二重指定は `conflict`。別名があっても DSH の既定値は実際に選べる ID で照合し、`missing` は省略せず元の ID 単位で示す。

## 結果の読み方

`null` は未取得・判定保留・対象外、`[]` は判定して該当なし。部分取得でも観測した件数・重複・能力は表示するが、片側だけにある ID は両側が揃うまで判定しない。能力は探索結果の `contextWindow`、`maxTokens`、`inputModalities` が対象。不明を非対応とは解釈しない。

`suspectedRemoved` はその接続先と取得範囲で見つからなかったという意味で、削除の指示ではない。インストール済み一覧との差は `catalogOnly` として区別する。`listed` は一覧内の一致のみを表し、認証や推論の成功を保証しない。

テスト: `node --test scripts/model-catalog-report.test.mjs`
