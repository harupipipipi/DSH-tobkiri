# 動画編集：チャット横のローカルタイムライン

[DSH-tobkiri #61](https://github.com/harupipipipi/DSH-tobkiri/issues/61) 用の任意の Web プラグインです。DSH 右サイドバーの [ガイドとタブ](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/client/ui-sidebar-right/README.md#L83-L88) を使い、既存のファイルプレビューを置き換えません。

## 使い方

1. チャット横の「＋」から「動画編集」を開き、「動画を選択」で端末の動画を1本選びます。ブラウザが再生できる WebM または MP4、最大64 MiB・15分。ファイル照合に Web Crypto を使うため、安全なコンテキストが必要です。
2. 再生位置をスライダーまたはミリ秒指定で動かします。「ここで分割」で2区間に分け、「ここを開始に」「ここを終了に」で選択区間の両端を詰めます。「前へ」「後へ」は区間の入れ替えです。元の動画は変更しません。
3. 区間を選び、字幕を1行ずつ入力します。区間の分割時は字幕も引き継ぎます。字幕だけを途中で変えたい場合も分割を使います。最大100区間、字幕は各240 UTF-16単位、元に戻す操作は20件までです。
4. **閉じる前に「編集JSONを保存」**。自動保存しません。再開時は「編集JSONを開く」で保存したファイルを選び、「元の動画を接続」で同じ動画を選択します。SHA-256と長さが一致しなければ接続せず、字幕と区間は維持します。素材がなくても字幕VTTは保存できます。

## 出力と範囲

- 編集JSON（版1）には素材の照合用ハッシュ・長さと、並び順に沿って元動画の各区間の開始・終了ミリ秒、字幕を記録します。素材本体、ファイル名、パス、チャットの本文やIDは含めません。JSONと字幕を他の人に渡す場合は、記載内容を確認してください。
- 字幕VTTは編集後の累積時間で出力します。字幕なしの区間も時間を消費します。時間範囲は開始を含み終了を含みません。プレビューはブラウザの動画シークを利用し、フレーム単位の描画精度を保証しません。
- [元の出力処理](https://github.com/harupipipipi/tobkiri/blob/d7567bec1b491acd4590bab3b5643c2995d1ec77/rumi_ai_1_10/ecosystem/rumi_workspace_surfaces/surface_helpers.py#L1181-L1225) と同じく MP4 レンダリングは行いません。このプラグインの出力は専用の編集JSONと WebVTT だけです。旧形式の読込、EDL、複数素材の合成、公開・アップロード機能はありません。

## 導入とテスト

Node.js 22.19以上を用意してこのディレクトリで実行します。最後のコマンドだけがプロファイルを変更します。実際のプロファイル名に合わせてください。

```sh
npm ci --ignore-scripts
npm run build
npm test
dsh plugin --profile web add "file:$PWD"
```

ブラウザエントリ `lib/client.js` はビルド時に生成し、React は DSH のものを使います。解除時は `dsh plugin --profile web remove tobkiri-video-timeline` を使用します。

ブラウザテストはビルド後、信頼できる公式 [DSHチェックアウト](https://github.com/deepseek-ai/deepseek-harness/commit/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87) と Chromium をローカルで指定します。

```sh
DSH_SOURCE=/path/to/deepseek-harness CHROMIUM=/path/to/chromium npm run test:ui
```

公式のモジュールローダー・スロット・右タブ登録と、テスト用の会話／表示状態で実行します。Chromium内で生成した無音の合成WebMだけを使用。実際に選択、編集、再生順の画素確認、JSONとVTTのダウンロード、再読込、素材の再照合、ブラウザの字幕パーサーによる時刻確認を行います。初期ページはローカルで応答し、外部通信は遮断します。Tauriや利用中のプロファイルでの動作確認ではありません。
