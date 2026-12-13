# Linux Computer Use の事前診断

**SDL の試験はプロセス内だけです。Linux の隔離デスクトップを選択・制御できません。** [移行先 #15](https://github.com/harupipipipi/DSH-tobkiri/issues/15) の前提を切り分ける独立した診断であり、DSH プラグインや Linux 用プロバイダーではありません。診断が通っても、既存の画面・キーボードとの隔離や CUA の認可を証明しません。

## 1. 前提を確認する

Node 24.24.0 で検証。依存の追加や DSH 起動は不要です。このディレクトリで実行します。

```sh
# 任意。照合したい信頼済みの公式 npm 展開先を明示
export DSH_MODULES=/path/to/dsh-install/node_modules
node check.mjs --check
```

実行中の画面を探しません。表示環境変数、ウィンドウ、入力デバイス、ポート、認証情報、プロファイルを読みません。環境や設定を変更しません。静的診断は次の固定箇所だけを調べ、パッケージを実行しません。

| JSON 項目 | 分かること |
| --- | --- |
| `displayCandidates` | Linux の `/usr/bin/Xvfb` と `/usr/bin/weston` それぞれのファイル種別と実行ビット。存在しても隔離、稼働、Wayland の利用可否は分かりません。未検出でも別の配置や実装は否定しません。 |
| `bundle` | [公式バンドルの対象 OS](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/cua-bundle/README.md#L42-L50) と[プロバイダー選択](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/cua-bundle/cordis.patch.yml#L1-L15)。固定版は macOS とネイティブ Windows のみ。 |
| `applicationAndInputPermission` | 固定版の [systemStatus が解釈できる OS](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/cua/src/access.ts#L42-L52) に Linux がありません。現在のアプリ許可や実際の入力権は調べません。 |
| `exclusiveSeat` | [登録の排他対象はプロバイダー名](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/computer-use/computer-use/src/index.ts#L15-L43)。[画面の占有](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/docs/subsystems/computer-use.md#L37-L48) や、観察と入力先を同一の画面世代に結び付ける証明ではありません。 |
| `stopAndRevoke` | 所有している実 Linux 仮想デスクトップがないため、停止・権限失効・入力資源の解放を確認していません。 |

`packageChecks` は `@deepseek-ai` 配下の `dsh-cua-bundle` の package.json と cordis.patch.yml、`dsh-cua` の src/access.ts と lib/index.js、`dsh-computer-use` の src/index.ts と lib/index.js を順に照合します。公式 npm 0.3.0-rc.1 と同じ SHA-256 の組にのみ上記の判定を出します。別版・欠落・未指定・リンクされたパッケージなどは未判定です。署名検証やインストール全体の保証ではありません。

## 2. 任意のプロセス内試験

Linux x86-64、`/usr/bin/python3`、システムの `/usr/lib/x86_64-linux-gnu/libSDL2-2.0.so.0` がある環境向けです。実画面への代替経路はありません。

```sh
node check.mjs --check --fixture=sdl-dummy
```

この指定のときだけ、固定の Python ファイルを環境変数の継承なしで別プロセス実行します。[SDL_VideoInit](https://wiki.libsdl.org/SDL2/SDL_VideoInit) で dummy を名指しし、[使用中の SDL ドライバー](https://wiki.libsdl.org/SDL2/SDL_GetCurrentVideoDriver) が dummy であることを確認してから 32×16 のソフトウェア描画面を作ります。OS の入力は取り込みません。座標 (8,8) へのクリックと文字「OK」だけを [SDL 内イベントキュー](https://wiki.libsdl.org/SDL2/SDL_PushEvent) に送ります。

- `delivered` は、このキューに受け付けられたことだけを示します。
- `effectObserved` は、同じ試験対象・次の版で [画素を取得](https://wiki.libsdl.org/SDL2/SDL_RenderReadPixels) し、前回と異なったことです。
- `postconditionVerified` は、期待した枠の変化・文字の形と全画素が別実装で一致した場合だけです。クリック後の確認ができなければ文字を送りません。
- `fixtureReleased` はこの子プロセスの終了処理の応答と正常終了の両方を確認した結果です。取消時も終了処理を要求し、上限 5 秒を超えた試験は強制終了し、解放の成功と扱いません。画素はメモリだけで扱い、出力にはハッシュだけを含めます。

**終了コード**：2＝診断終了・実デスクトップ利用不可、3＝追加試験も未確認、64＝指定不正、130＝追加試験の取消。試験が成功しても実デスクトップを利用可能と返す経路はありません。

## 試験と残る条件

```sh
npm test
npm run test:dummy
# 上記の DSH_MODULES を指定し、信用できる公式依存だけで実行
npm run test:official
```

- 標準試験はホスト差、固定パス、候補ありでも利用不可、版違い、リンク、CLI の明示指定を検証します。
- dummy 試験は異なるプロセスと観察版の混同、同時要求、取消、終了後の要求、描画の無変化・異常を検証します。
- 公式試験は 0.3.0-rc.1 の `CuaAccess.systemStatus` に合成応答だけを渡し、Linux が拒否されることを確認します。[公式オブジェクト API](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/cua/src/api.ts#L39-L71) と閉じた試験用ディスパッチャーで固定画面を照合します。画像参照は試験用のメモリ内代替で、正式な添付、承認経路、実 Agent の起動、実アプリの操作ではありません。

[移行元 #1084](https://github.com/harupipipipi/tobkiri/issues/1084) の [既存 Host 境界](https://github.com/harupipipipi/tobkiri/issues/1084#issuecomment-5439224405) を踏まえ、[旧 #221](https://github.com/harupipipipi/tobkiri/pull/221) の別実装は移植しません。実デスクトップの明示選択・所有・入力前の許可・停止確認は未実装です。プレビューや手動キーボード捕捉もなく、[追記のキーボード退出要件](https://github.com/harupipipipi/DSH-tobkiri/issues/15#issuecomment-7644615377)（[元 #1000](https://github.com/harupipipipi/tobkiri/issues/1000)）を検証したとはしません。
