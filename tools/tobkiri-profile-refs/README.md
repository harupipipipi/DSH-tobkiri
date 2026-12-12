# 専用プロファイルの資格情報参照（Linux・試験版）

同じ専用ホーム内で、**プロファイルごとに1つの参照先だけを許可する**、信頼済みのローカル Host 向け部品です。参照名が同じでも、別プロファイルの値や環境変数は借りません。通常の `dsh --profile`、標準 Web、Tauri の資格情報設定は変えません。

## 新規配置と確認

公式 DSH 0.3.0-rc.1 の依存がある環境で、ソースツリーや共有・同期フォルダの外に、自分だけが使える新しい作業ディレクトリを用意します。そこで次のように実行します。引数に値やファイルパスを渡す機能はありません。

```sh
node /path/to/tobkiri-profile-refs/profile.mjs new-home
node /path/to/tobkiri-profile-refs/profile.mjs authorize first model
node /path/to/tobkiri-profile-refs/profile.mjs authorize second model
node /path/to/tobkiri-profile-refs/profile.mjs check first model
```

- `new-home` は現在のディレクトリ直下に専用の `.tobkiri-profile-host` を作ります。同名の場所が既にあれば停止します。通常の DSH ホームを起点にしません。
- `authorize` は選んだ別名に対して新しい公式プロファイル、参照先の登録印、空の資格情報文書を用意します。既存の同名プロファイル・途中まで作成された場所への上書き、再登録や復旧はしません。許可する参照は `model`（`TOBKIRI_LOCAL_MODEL_KEY`）と `search`（`TOBKIRI_LOCAL_SEARCH_KEY`）のどちらか1つです。API 呼出しや利用承認の代わりではありません。
- `check` の成功出力は `{"configured":false}` または `{"configured":true}` だけです。新規作成直後は前者です。未登録・紛失・権限不備・形式不明はエラー終了します。値の正当性、接続先の有効性は判定しません。
- この版には資格情報の入力画面・移行・複製・復元・エクスポート機能がありません。実際のキーや既存の資格情報ファイルをテストに使わないでください。

## 組み込む側の契約

`runProfile(alias, source, consume)` は公式 `initProfile` で作った空の構成を検証し、毎回新しい公式 Loader を起動します。未設定なら利用側を呼びません。設定済みなら、信頼済み Host にあらかじめ組み込んだ `consume(ctx, ref)` を1回だけ実行し、終了時に破棄します。設定や CLI から任意のコードやパスを指定する入口はありません。利用側の戻り値・例外文は外に渡しません。

```js
import { runProfile } from 'tobkiri-profile-refs';

const { configured } = await runProfile('first', 'model', async (ctx, ref) => {
  const info = await ctx.credentials.describe(ref);
  if (!info.configured || info.writable) throw Error();
  // ここでは状態確認のみ。Context やサービスを保持しないこと。
});
```

許可された Host 内のサービスは公式 `LocalCredentialProvider` を読み取り専用に限定したものです。保存先を明示し、監視を止め、空の `launchEnvironment` をマウント前に渡します。標準の設定レイヤー、Home や作業場所の `.env`、共有ファイルは読み込みません。サービスが無いときに環境変数へ移る通常の補助関数にも、空のスナップショットしか渡りません。対象が不明な場合はサービス利用前に止めます。

登録印には乱数 ID、ディレクトリの識別情報、プロファイル名と参照名を含めます。通常ファイル・所有者・モード（専用ディレクトリ 0700、専用文書 0600）と形式を確認します。専用文書の登録ヘッダーとバージョン1、許可した参照の単一行の値（英字始まり、英数字と `._~-`、最大255文字）だけを扱います。OAuth、他のレコード、旧形式の自動変換には対応しません。紛失や更新を検知したらその起動の利用を停止し、自動再試行はしません。

**制約:** この部品の外で標準 DSH を直接起動したときや、外部 SDK が独自に認証を探索するときまでは制御できません。公式の資格情報文書は平文です。同じ OS ユーザーや同一プロセスのコードからの秘密保護、攻撃者による同時書換えの完全な検出、暗号化、資格情報の別プロファイルへの移動は保証しません。新しい専用配置でのみ使用し、同時編集を避けてください。

## テスト

`node --test test/profile.test.mjs` を Linux / Node 24.24.0 と公式 DSH 0.3.0-rc.1 の依存で実行します。テストごとに一時ホームを生成し、公式ストアにテスト専用の無効な文字列だけを保存します。通常の挙動を確認する対照実験以外では、共有ファイルと `.env` への読み込みもガードします。ネットワーク・テスト子プロセスからの追加コマンドは禁止し、照合は子プロセスの内部だけで行います。
