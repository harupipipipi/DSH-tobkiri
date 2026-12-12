import test from 'node:test'
import assert from 'node:assert/strict'
import { compare, routes, logins, locations, stops, maxSites } from '../src/targets.js'

const base = 'https://docs.example.invalid'
const review = fields => compare({
  route: 'devtools', login: 'existing', location: 'local', stop: 'pause', base, sites: base, ...fields,
})

test('exact HTTPS origins only: port 443 is implicit, case is irrelevant, no sibling or suffix matches', () => {
  const result = review({ sites: [
    'HTTPS://DOCS.EXAMPLE.INVALID:443/', base + ':9443', 'https://a.docs.example.invalid',
    'https://example.invalid', 'https://other.example.invalid', 'https://notdocs.example.invalid',
    'https://docs.example.invalid.more.invalid', 'https://a.docs.example.invalid:9443',
  ].join('\r\n') + '\n' })
  assert.equal(result.excluded, 7)
  assert.deepEqual(result.rows.map(row => row.reason), [
    '同じオリジン', 'ポートが異なる', '子ドメインは別', '親ドメインは別', '別のホスト', '別のホスト', '別のホスト',
    '子ドメインは別・ポートも異なる',
  ])
  assert.equal(result.rows[0].site, base)
  assert.equal(review({ base: base + ':8443', sites: base + ':8443/' }).excluded, 0)
  assert.equal(review({ base: base + ':8443' }).excluded, 1)
})

test('never reduce a URL with path, private details or ambiguous authority to a broader comparison', () => {
  for (const value of ['http://example.invalid', 'wss://example.invalid', 'file:///page', base + '/page',
    base + '?private=placeholder', base + '#private', 'https://private@example.invalid',
    'https://a:private@example.invalid', 'https://example.invalid\\page', 'https://*.example.invalid',
    'https://xn--ab.example.invalid', 'https://例.invalid', 'https://x..invalid', 'https://-x.invalid',
    'https://127.0.0.1', 'https://127.1', 'https://[::1]', 'https://localhost', 'https://x.local',
    'https://x.internal', 'https://x.onion', base + '.', base + ' ', ' ' + base, base + ':0', base + ':65536',
    base + ':0443', base + ':\t443', 'https://a\u202e.invalid', 'https://a\u200b.invalid']) {
    for (const input of [{ base: value }, { sites: base + '\n' + value }]) {
      const result = review(input)
      assert.deepEqual(Object.keys(result), ['error'])
      assert.doesNotMatch(result.error, /private|https?:|placeholder/)
    }
  }
})

test('empty and over-limit entries and malformed choices fail without partial output', () => {
  for (const fields of [{ base: '' }, { sites: '' }, { sites: base + '\n\n' + base },
    { sites: Array(maxSites + 1).fill(base).join('\n') }, { route: 'constructor' }, { stop: '' },
    { location: ['unknown'] }, { login: 'unexpected' }, { sites: [base] }, { base: null }]) {
    assert.deepEqual(Object.keys(review(fields)), ['error'])
  }
  assert.ok(compare(null).error)
  assert.equal(review({ sites: Array(maxSites).fill(base).join('\n') }).rows.length, 8)
})

test('a narrower input list changes the next decision without mutating the original or widening the base', () => {
  const original = review({ sites: base + '\nhttps://other.invalid' })
  assert.match(original.headline, /範囲外/)
  const retained = original.rows.filter(row => !row.outside).map(row => row.site).join('\n')
  const next = review({ sites: retained })
  assert.match(next.headline, /実効範囲は未確認/)
  assert.equal(next.base, original.base)
  assert.equal(original.rows.length, 2)
  assert.equal(next.rows.length, 1)
})

test('login and device contradictions are different from a matching origin', () => {
  for (const route of ['playwright', 'devtools', 'stagehand', 'app']) {
    assert.match(review({ route, login: 'clean' }).mismatch[0], /新規隔離/)
  }
  assert.match(review({ route: 'isolated' }).mismatch[0], /引き継げません/)
  assert.match(review({ location: 'separate', route: 'isolated', login: 'clean' }).mismatch[0], /別端末/)
  assert.match(review({ location: 'separate', route: 'app' }).mismatch[0], /別端末/)
  assert.equal(review({ login: 'unknown', location: 'unknown' }).mismatch.length, 2)
  assert.match(review({ route: 'isolated', login: 'clean' }).headline, /未確認/)
  assert.match(review({ route: 'isolated', login: 'existing' }).headline, /見直し/)
})

test('different ways to stop are not interchangeable', () => {
  assert.match(review({ stop: 'pause' }).boundary, /自動再接続/)
  assert.match(review({ stop: 'cancel' }).boundary, /元に戻りません/)
  assert.match(review({ stop: 'revoke' }).boundary, /ログアウト/)
  assert.match(review({ stop: 'close' }).boundary, /開いたまま/)
  assert.match(review({ route: 'isolated', stop: 'close' }).boundary, /ターン終了だけではありません/)
  assert.match(review({ route: 'stagehand', stop: 'cancel' }).boundary, /推論/)
  assert.match(review({ route: 'stagehand' }).data, /別途設定されたモデル/)
  assert.match(review({ route: 'app' }).boundary, /直ちに止まりません/)
})

test('all option combinations stay descriptive, with no success, approval, identity or connection object', () => {
  let checked = 0
  for (const route of Object.keys(routes)) for (const login of Object.keys(logins)) {
    for (const location of Object.keys(locations)) for (const stop of Object.keys(stops)) {
      const r = review({ route, login, location, stop })
      assert.ok(r.headline && r.boundary && r.timing && r.data && r.target)
      assert.doesNotMatch(JSON.stringify(r), /接続済み|許可済み|接続可能|適用済み|接続成功/)
      assert.deepEqual(Object.keys(r).sort(), ['base', 'boundary', 'data', 'excluded', 'headline', 'mismatch',
        'rows', 'target', 'timing'])
      checked++
    }
  }
  assert.equal(checked, 180)
})
