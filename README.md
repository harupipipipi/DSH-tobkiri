> 実行基盤は DeepSeek 公式の [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness) です。デスクトップアプリは [MochiNek0/dsh-desktop](https://github.com/MochiNek0/dsh-desktop) から fork しました。

# DSH-tobkiri

Tobkiri のデスクトップクライアントです。ローカルで起動した DeepSeek Harness の画面を Tauri のウィンドウで開きます。会話から調査や編集に進む手順（Flow）と、その作業に合った画面を、一つのプラグインとして追加できるようにするのが目標です。

[English](README.en.md)

## 現在の機能

MochiNek0 版から引き継いだクライアントは、OS の WebView に `dsh web` を表示します。会話、モデル設定、ツールの実行は DSH が担当します。DSH の `web` プロファイルに対応したプラグインを読み込めるので、サイドバーや会話内のツール表示を拡張できます。

**監視エージェント**（[`watchdog/`](watchdog/README.md)）を同梱しています。ユーザーがエージェントを叱ったり指摘したりした内容を覚え、タスクが終わるたびに同じミスがないか確認します。同じミスが見つかったら、そのときの指摘文をそのまま自動で送り直します。プラグインパネルからインストールできます。

## Tobkiri で開発する機能

- **画面と Flow の拡張** — たとえば調査ボードを追加し、ユーザーが選んだ調査結果を次の処理に渡せるようにします。
- **操作の承認** — プラグインがファイル変更や外部送信を要求したとき、専用画面に対象と内容を表示し、Rust ホストがユーザーの許可した操作を実行する設計です。

## 開発用に起動する

Rust、Node.js 22.19.0 以降、OS に対応した [Tauri 2 の開発環境](https://v2.tauri.app/start/prerequisites/) を用意してください。macOS または Linux では次の手順で起動できます。

```sh
git clone https://github.com/harupipipipi/DSH-tobkiri.git
cd DSH-tobkiri
npm ci
DSH_HOME="$HOME/.dsh-tobkiri-dev" npm run dev
```

この例では、開発用の DSH セッション・設定・認証情報を `~/.dsh-tobkiri-dev` に保存します。`DSH_HOME` を省略すると DSH の既定値 `~/.dsh` を使います。ローカルに DSH がない場合は、初回セットアップ時のダウンロードにネットワーク接続が必要です。

## ライセンスと謝辞

デスクトップクライアントは MochiNek0 による MIT ライセンスの実装を引き継いでいます。会話とプラグイン実行の基盤を開発した DeepSeek Harness の皆さんにも感謝します。[デスクトップクライアントのライセンス](LICENSE) · [DeepSeek Harness のライセンス](https://github.com/deepseek-ai/deepseek-harness/blob/master/LICENSE)
