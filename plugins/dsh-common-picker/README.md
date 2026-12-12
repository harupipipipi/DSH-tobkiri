# プラグイン共通ピッカー

DSH の web プロファイル用です。既存の [コマンド用 popupSelect](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-commands/src/client/contract.ts) は置き換えません。独自のコマンドを `action` として追加し、検索をデータソース側に渡すページング、複数選択、確定時の再照合を設定・コンポーザーと同じダイアログで扱います。

## 試す

対象は DSH 0.3.0-rc.1 の web 構成です。以下は **試験用プロファイルの設定を変更** する手順です。プラグイン管理時には DSH が依存関係を取得する場合があります。普段使っているプロファイルとは分けてください。

```sh
cd plugins/dsh-common-picker
npm pack --offline --ignore-scripts
export DSH_HOME="$HOME/.dsh-picker-test"
dsh plugin --profile web add "file:$PWD/dsh-tobkiri-common-picker-0.1.0.tgz"
dsh --profile web
```

- `/tb-space` または設定の「参照ワークスペース」で、表示済みのワークスペースから一つを選びます。
- `/tb-threads`、コンポーザー、設定の「会話リスト」では、会話を複数選べます。アーカイブ済み・空と判定済みの会話・サブエージェントは候補から外します。一覧の要約で空でないと分かる会話だけ選択できます。起動直後など、要約が未確認の行は末尾に理由付きで表示し、確定できません。必要なら対象の会話を開いてから再検索してください。ピッカーから会話の本文は読み込みません。
- 同名の候補には識別番号と、会話では取得できた場合に更新日時を付けます。番号は表示用で、選択の照合には元の ID を使います。
- これは**その画面で見返すための一時メモ**です。再度開くと前の選択を確認できます。コマンドとコンポーザーは会話 ID ごと、設定は別枠です。接続リセットやプラグイン停止で消えます。ワークスペースの切り替え、会話への挿入や送信、設定保存、新規 API 呼び出しは行いません。

ボタンを Tab で選び Enter で開き、検索欄に入力します。上下キーで有効な候補に移動し、Space または Enter で選択します。Tab で「さらに表示」「確定」「キャンセル」などへ移れます。Esc は破棄して元の操作位置に戻ります。スラッシュコマンドから開いた場合、同じ会話の入力欄がまだ表示されていれば、確定・キャンセル後にそのまま入力を続けられます。検索が失敗したら「再試行」、確定に失敗したら前回の選択に戻ってやり直せます。

## 他のブラウザプラグインから使う

信頼するプラグイン側で使用可能なソースと処理の Map を用意し、定義には ID と表示情報だけを記述します。これは追加の権限を付与する仕組みではありません。下記は登録例です。`profileSource` と `chooseProfile` は呼び出し側が実装したアダプターです。型は [lib/types.d.ts](lib/types.d.ts) にあります。

```js
const definition = {
  id: 'reviewer',
  label: 'レビュー担当',
  source: 'profiles.list',
  action: 'review.choose',
  mode: 'single',
  command: 'tb-reviewer',
  surfaces: ['composer', 'settings'],
};

ctx.inject(['tobkiriPickers'], scope => {
  scope.effect(() => scope.tobkiriPickers.register(definition, {
    sources: new Map([['profiles.list', profileSource]]),
    actions: new Map([['review.choose', chooseProfile]]),
  }));
});
```

- ソースは `type`（例: `profile`）、`search({target,query,cursor,limit,signal})`、`resolve({target,ids,signal})` を提供します。検索は `{items,next}`、再照合は指定 ID の現在の項目の配列を返します。項目は `{id,label,disabledReason?}` で、表示はテキストだけです。ID は同じ対象に対して安定・一意にし、他の対象に使い回さないでください。
- 操作は同じ `source`、`type`、`mode` に限定します。`allowed(target)` はその対象と操作に対する**現在の**許可を同期的に判定します。対象は会話 ID、設定の場合は `null` です。選択確定時には改めて ID・表示名・無効理由・権限を照合します。
- `commit({target,value,signal})` は成功時だけ `true` を返します。単一なら `{mode:'single',value:{type:'profile',id:'p1'}}`、複数なら `{mode:'multiple',values:[{type:'profile',id:'p1'}]}` です。複数選択は空にもできます。検索結果の生オブジェクトは渡しません。
- 入力変更・閉じる操作・登録解除で未完了の処理を中断します。取り消しに応じない検索の遅着結果も捨てます。上限は検索語 120 文字、ID とカーソル各 256 文字、表示名と無効理由各 160 文字、1 ページ 25 件、1 検索 500 件、選択 32 件です。
- URL・コード・オブジェクトパスなど、定義の未知のフィールドは拒否します。定義の検証はインストールしたプラグイン自体の隔離ではありません。外部に影響する処理を登録する場合、実行側でも現在の権限、対象、候補の状態を検証し、必要な承認を得てください。UI の巻き戻しは外部処理を取り消しません。

## 検証範囲

`npm test` は Node.js のみで動作します。`npm run test:browser` は開発依存と Playwright 用 Chromium を準備した環境で実行します。既存の Chromium を使う場合は `CHROMIUM_PATH` を指定できます。React と Chromium は実物で、DSH のローダー・スロット・コマンド・一覧は合成データです。実プロファイルの起動やスクリーンリーダーの読み上げまでは検証しません。
