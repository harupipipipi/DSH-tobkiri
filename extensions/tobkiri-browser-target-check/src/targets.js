// Compare a user's *intention*, never effective access, device identity or liveness.
// No DSH configuration, endpoint, tab, network, token or browser API is an input.
export const routes = {
  playwright: 'Playwright MCP · 既存ブラウザー',
  devtools: 'Chrome DevTools MCP · 既存ブラウザー',
  stagehand: 'Stagehand · 既存ブラウザー',
  isolated: 'Playwright / DevTools MCP · 新規隔離',
  app: 'Computer Use · アプリ操作',
}
export const logins = {
  existing: '既存のログイン状態を使いたい',
  clean: '今のログイン状態を使いたくない',
  unknown: 'まだ決めていない',
}
export const locations = {
  local: 'DSH と対象ブラウザーは同じ端末を想定',
  separate: 'DSH と対象ブラウザーは別の端末を想定',
  unknown: 'どの端末で動くか不明',
}
export const stops = {
  pause: '新しい取得・操作を止め、手動で再開したい',
  cancel: '進行中の操作も止めたい',
  revoke: '接続を解除し、再接続の権限も失効させたい',
  close: 'ブラウザー自体も終了させたい',
}
export const maxSites = 8

// Only exact ASCII HTTPS origins. Never trim down a page URL to a wider origin.
// No demand to resolve hosts, classify their networks, or accept every valid URL.
function origin(value) {
  if (typeof value !== 'string' || value.length > 270) return
  const pieces = /^https:\/\/([a-z0-9.-]+)(?::([1-9]\d{0,4}))?\/?$/i.exec(value)
  if (!pieces) return
  const host = pieces[1].toLowerCase()
  const labels = host.split('.')
  if (host.length > 253 || labels.length < 2 || labels.some(s =>
    s.startsWith('xn--') || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))) return
  const end = labels.at(-1)
  if (!/^[a-z]{2,63}$/.test(end) || ['localhost', 'local', 'internal', 'onion', 'arpa'].includes(end)) return
  const port = Number(pieces[2] ?? 443)
  if (port > 65535) return
  return { host, port, value: 'https://' + host + (port === 443 ? '' : ':' + port) }
}

function relation(base, candidate) {
  if (base.host === candidate.host) return base.port === candidate.port ? '同じオリジン' : 'ポートが異なる'
  const reason = candidate.host.endsWith('.' + base.host) ? '子ドメインは別' :
    base.host.endsWith('.' + candidate.host) ? '親ドメインは別' : '別のホスト'
  return reason + (base.port === candidate.port ? '' : '・ポートも異なる')
}

function assess({ route, login, location, stop }) {
  const app = route === 'app', isolated = route === 'isolated', stagehand = route === 'stagehand'
  const mismatch = []
  if (isolated && login === 'existing') mismatch.push('新規隔離では既存のログインを引き継げません。')
  if (!isolated && login === 'clean') mismatch.push('今のログインを避ける目的には合いません。新規隔離と比較してください。')
  if (login === 'unknown') mismatch.push('先に既存のログインを使うか決めてください。')
  if (location === 'unknown') mismatch.push('DSH とブラウザーが動く端末を特定してください。')
  if (location === 'separate' && isolated) mismatch.push('新規隔離は DSH 側で起動します。別端末の既存ブラウザーが対象にはなりません。')
  if (location === 'separate' && app) mismatch.push('アプリ操作の許可は別端末のブラウザーを指定する手段ではありません。')

  const target = app ? 'アプリの許可はサイト別ではありません。対象ウィンドウやタブの切り替えに注意してください。' :
    isolated ? '会話の起動ごとに新しい Chromium を使います。隔離は閲覧可能なサイトを限定しません。' :
      'ブラウザーは外部の所有です。既存タブやログインが使われ得ます。同じプロバイダー内で会話が占有しても、別の利用者やプロセスは操作できます。'
  const timing = app ? 'アプリ許可とサイトへの同意は別です。' :
    stagehand ? '最初のブラウザーツール呼び出しで初期化します。' :
      'プロバイダー読込後の会話作成・再開時に初期化します。初回のツール操作より前です。'
  const data = app ? '操作対象の画面やアプリ情報は、許可したいサイトだけに限られません。' :
    stagehand ? 'ページの操作・観察・抽出には別途設定されたモデルを使います。結果は通常の履歴に、対応する画像は添付に残り得ます。' :
      'タブやページの情報、操作結果、対応する画像はツール結果としてモデルや会話履歴に渡り得ます。'
  let boundary
  switch (stop) {
    case 'pause':
      boundary = app ? '保存した許可を「再確認」に戻しても、現在の会話が持つアクセスは直ちに止まりません。' :
        stagehand ? '接続の占有は一時停止ではありません。次の取得や操作を明示再開まで保留する保証はありません。' :
          '自動再接続が無効でも一時停止とは異なります。会話を新規作成・再開すると接続を試み得ます。'
      break
    case 'cancel':
      boundary = app ? '会話が待機状態になっても入力の解放が終わっていない場合があります。' :
        stagehand ? '取消待ちの間も処理や推論が続くことがあります。送達済みの操作は元に戻りません。' :
          'ツールを取り消しても、すでに届いたクリックや移動は元に戻りません。'
      break
    case 'revoke':
      boundary = app ? '記憶したアプリの許可を消すことと、実行中の会話から権限を取り消すことは別です。' :
        isolated ? '隔離ブラウザーの終了は、サイト側にある認証や端末の資格情報の失効を証明しません。' :
          '切断しても外部ブラウザーは残ります。再接続の拒否やサイト側でのログアウトを証明できません。'
      break
    case 'close':
      boundary = app ? 'アプリの許可変更はブラウザーの終了ではありません。' :
        isolated ? '会話の実行環境を破棄すると、所有するブラウザーを閉じます。ターン終了だけではありません。' :
          '接続を解放しても、外部ブラウザーとそのページは開いたままです。'
  }
  return { mismatch, target, timing, data, boundary }
}

export function compare(plan) {
  for (const [key, options] of Object.entries({ route: routes, login: logins, location: locations, stop: stops })) {
    if (typeof plan?.[key] !== 'string' || !Object.hasOwn(options, plan[key])) return { error: '方式と条件をすべて選んでください。' }
  }
  const base = origin(plan.base)
  if (!base) return { error: '基準にする HTTPS オリジンを 1 件だけ入力してください。' }
  if (typeof plan.sites !== 'string' || !plan.sites || plan.sites.length > 2200) return { error: '利用候補を入力してください。' }
  const lines = plan.sites.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  if (!lines.length || lines.length > maxSites) return { error: '利用候補は 1～8 行です。' }
  const rows = []
  for (const [i, line] of lines.entries()) {
    const site = origin(line)
    if (!site) return { error: '利用候補の ' + (i + 1) + ' 行目は対象外の形式です。' }
    rows.push({ site: site.value, reason: relation(base, site), outside: base.value !== site.value })
  }
  const excluded = rows.filter(row => row.outside).length
  const advice = assess(plan)
  const headline = excluded ? '範囲外の候補を外してください' :
    advice.mismatch.length ? '方式または条件を見直してください' : '入力上は同じ範囲です。実効範囲は未確認です'
  return { base: base.value, rows, excluded, headline, ...advice }
}
