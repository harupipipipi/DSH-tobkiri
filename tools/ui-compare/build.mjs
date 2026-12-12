// Emit one offline file; only these checked-in sources can become active content.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const hash = (text, encoding) => createHash('sha256').update(text).digest(encoding);
const css = read('./compare.css');
const script = read('./scene.js') + '\n' + read('./compare.js');
const version = hash(JSON.stringify([read('./build.mjs'), css, script]), 'hex');
const policy = [
  "default-src 'none'", "base-uri 'none'", "form-action 'none'",
  "style-src 'sha256-" + hash(css, 'base64') + "'",
  "script-src 'sha256-" + hash(script, 'base64') + "'",
].join('; ');

process.stdout.write(`<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="${policy}">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>予定表の UI 比較 | Tobkiri</title>
  <style>${css}</style>
</head>
<body data-version="${version}">
<main>
  <header>
    <div class="brand"><i aria-hidden="true"></i>Tobkiri <span>/</span> UI 比較</div>
    <span class="revision">固定データ · agenda-v1 · ${version.slice(0, 8)}</span>
  </header>
  <section class="intro">
    <div>
      <h1>予定表のレイアウト比較</h1>
      <p>高さ 330 px の枠に同じ 5 件を描くローカルデモです。実機やモデルの性能は評価しません。</p>
    </div>
    <button type="button" id="redraw">再描画して計測</button>
  </section>
  <noscript>計測にはこのファイルに含まれるスクリプトが必要です。</noscript>
  <section id="invalid" role="alert" hidden>
    比較条件または版が一致しません。元のファイルを開いてください。
    <button type="button" id="reset">この版の初期条件に戻す</button>
  </section>
  <section id="bench" hidden>
    <form aria-label="両案の共通条件">
      <fieldset><legend>画面幅</legend>
        <label><input type="radio" name="width" value="320"><span>320 px</span></label>
        <label><input type="radio" name="width" value="440"><span>440 px</span></label>
      </fieldset>
      <fieldset><legend>テーマ</legend>
        <label><input type="radio" name="theme" value="light"><span>ライト</span></label>
        <label><input type="radio" name="theme" value="dark"><span>ダーク</span></label>
      </fieldset>
      <fieldset><legend>予定名</legend>
        <label><input type="radio" name="titles" value="normal"><span>標準</span></label>
        <label><input type="radio" name="titles" value="long"><span>長文</span></label>
      </fieldset>
      <label class="missing"><input type="checkbox" name="missing"> B の未取得を試す</label>
    </form>
    <div id="pair"></div>
    <p id="difference" role="status"></p>
    <details>
      <summary>計測根拠と再現コード</summary>
      <p>最初に見える件数は、スクロール前に枠内に全体が収まる予定の数です。予定名の省略は表示領域を超えたタイトルの数、縦の超過は内容の高さから表示枠の高さを引いた値です。実測値は CSS px 単位で、フォントやブラウザーにより変わります。</p>
      <p>この HTML とアドレス末尾の # 以降を保管すると、同じ版と条件で再描画できます。差は A から B を引いた値です。どの案も自動で採用・公開されません。</p>
      <pre id="evidence" tabindex="0"></pre>
    </details>
  </section>
</main>
<script>${script}</script>
</body>
</html>
`);
