import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { readManifest, compare } from '../src/review.js'

const file = (s, name = 'manifest.json', path = '') =>
  Object.defineProperty(new File([s], name), 'webkitRelativePath', { value: path })
const json = (fields = {}) => JSON.stringify({ name: '合成の候補', manifest_version: 3, version: '1', ...fields })
const review = fields => readManifest(file(json(fields)))

test('hash the exact file, not the parsed object; compare numeric versions, not labels', async () => {
  const first = await review({ version: '1.9', minimum_chrome_version: '126' })
  assert.equal(first.minimum, '126')
  assert.equal(compare(first).status, 'single')
  assert.equal(compare(first, first).status, 'identical')
  const source = json({ version: '1.9', minimum_chrome_version: '126' }) + ' '
  const second = await readManifest(file(source))
  assert.equal(second.digest, createHash('sha256').update(source).digest('hex'))
  assert.notEqual(second.digest, first.digest)
  assert.equal(compare(second, first).status, 'repacked')
  assert.equal(compare(await review({ version: '1.9.0.0' }), first).status, 'repacked')
  assert.equal(compare(await review({ version: '1.10' }), first).status, 'newer')
  assert.equal(compare(first, await review({ version: '2', version_name: '0.1' })).status, 'older')
})

test('an optional permission moving to required must not look unchanged', async () => {
  const previous = await review({ optional_permissions: ['tabs'], permissions: ['activeTab'],
    optional_host_permissions: ['https://alpha.invalid/*'] })
  const current = await review({ permissions: ['tabs', 'activeTab'], host_permissions: ['https://alpha.invalid/*'] })
  const { diff } = compare(current, previous)
  assert.deepEqual(diff.permissions.map(v => v.change), ['added', 'kept'])
  assert.deepEqual(compare(current, previous).promoted, [current.rows.permissions[0], 'https://alpha.invalid/*'])
  assert.equal(diff.host_permissions[0].change, 'added')
  assert.equal(diff.optional_permissions[0].change, 'removed')
  assert.equal(diff.optional_host_permissions[0].change, 'removed')
  assert.ok((await review({ permissions: ['tabs'], optional_permissions: ['tabs'] })).unknown.length)
})

test('host paths never imply a permission boundary; flag broad declarations and ports', async () => {
  const { rows, notes } = await review({ host_permissions: [
    'https://alpha.invalid/sub/*', '*://*.alpha.invalid:8080/*', '<all_urls>', 'file:///private/path',
  ] })
  assert.deepEqual(rows.host_permissions, ['https://alpha.invalid/*', '*://*.alpha.invalid:8080/*',
    '<all_urls>', 'file:///*'])
  assert.doesNotMatch(JSON.stringify({ rows, notes }), /private/)
  for (const hint of ['ワイルドカード', 'ポート', 'パス', 'すべて', 'ローカル']) assert.match(notes.join(''), new RegExp(hint))
})

test('script groups keep includes, exclusions, framing, timing, world and multiplicity together', async () => {
  const block = {
    matches: ['https://*.alpha.invalid/path/*'], exclude_matches: ['https://x.alpha.invalid/path/*'],
    include_globs: ['*path*'], exclude_globs: ['*omit*'], js: ['hidden.js'], css: ['hidden.css'],
  }
  const previous = await review({ content_scripts: [block, block] })
  const current = await review({ content_scripts: [block, { ...block, all_frames: true, run_at: 'document_start',
    world: 'MAIN', match_about_blank: true, match_origin_as_fallback: true }], background: { service_worker: 'hidden.js' } })
  const { diff } = compare(current, previous)
  assert.deepEqual(diff.content_scripts.map(v => v.change), ['kept', 'added', 'removed'])
  for (const term of ['x.alpha.invalid/path/*', '*path*', '*omit*', '全フレーム', 'document_start', 'MAIN',
    'about:blank', '作成元', 'JS 1件・CSS 1件']) assert.ok(diff.content_scripts[1].text.includes(term))
  assert.equal(diff.background[0].change, 'added')
  assert.doesNotMatch(JSON.stringify(current), /hidden/)
})

test('unsafe labels, unknown APIs, extra injection fields and unsupported surfaces never produce an all-clear', async () => {
  const record = await review({
    name: '<script>untrusted</script>', description: 'untrusted', permissions: ['unreviewedFeature', '<untrusted>'],
    externally_connectable: { matches: ['untrusted'] }, oauth2: { client_id: 'untrusted' },
    web_accessible_resources: ['untrusted'], declarative_net_request: { unknown: 'untrusted' },
    content_scripts: [{ matches: ['<all_urls>'], css: ['untrusted'], unsupported: 'untrusted' }],
  })
  assert.ok(record.unknown.length >= 6)
  assert.ok(record.rows.permissions.every(s => s.includes('未評価')))
  assert.doesNotMatch(JSON.stringify(record), /untrusted/)
})

test('reject other formats, unsupported host forms, malformed permission sets and invalid flags', async () => {
  for (const value of ['https://u@x.invalid/*', 'https://x.invalid/?private', 'chrome://settings/*',
    'https://x.invalid:65536/*', '*://a.*.invalid/*', 'https://x.invalid', 'file://example.invalid/*',
    'https://x.invalid:00/*', 'https://a.invalid/#fragment']) {
    await assert.rejects(review({ host_permissions: [value] }), /^Error: pattern$/)
  }
  for (const bad of [{ manifest_version: 2 }, { permissions: null }, { permissions: 'tabs' },
    { permissions: [false] }, { permissions: ['tabs\u202e'] }, { host_permissions: [{}] }, { background: {} },
    { content_scripts: [{ matches: ['<all_urls>'] }] },
    { content_scripts: [{ matches: ['<all_urls>'], all_frames: 'false', js: ['a.js'] }] },
    { content_scripts: [{ matches: ['file:///private/name'], css: ['a.css'] }] }]) {
    await assert.rejects(review(bad))
  }
})

test('matching hidden labels do not establish a shared API or a required/optional overlap', async () => {
  const previous = await review({ version: '1.9', permissions: ['tabs', 'unreviewedFeature', '合成の候補'] })
  const candidate = await review({ version: '1.10', permissions: ['tabs', 'unreviewedFeature', '資料ビューア'],
    optional_permissions: ['合成の候補'] })
  assert.equal(candidate.rows.permissions[2], '非表示の API 名（未評価）')
  assert.equal(previous.rows.permissions[2], candidate.rows.permissions[2])
  assert.deepEqual(compare(candidate, previous).diff.permissions.map(row => row.change), ['kept', 'kept', 'unknown'])
  assert.equal(compare(candidate, candidate).diff.permissions[2].change, 'kept')
  assert.equal(compare(candidate).diff.permissions[2].change, 'current')
  assert.doesNotMatch(candidate.unknown.join(''), /必須と任意の両方に同じ指定/)
  assert.match(candidate.unknown.join(''), /非表示の API 名/)
  const overlap = await review({ permissions: ['資料ビューア'], optional_permissions: ['資料ビューア'] })
  assert.match(overlap.unknown.join(''), /必須と任意の両方に同じ指定/)
  assert.doesNotMatch(JSON.stringify([candidate, overlap]), /資料ビューア/)
})

test('conservative version bounds', async () => {
  for (const v of ['0.0.0.1', '1', '65535', '0.65535.255.0']) assert.equal((await review({ version: v })).version, v)
  for (const version of ['0', '0.0', '1.01', '1.0.', '65536', '1.2.3.4.5', '2/3', 1]) {
    await assert.rejects(review({ version }), /^Error: version$/)
  }
})

test('duplicate keys including escaped and nested names, invalid UTF-8 and prototype names fail closed', async () => {
  for (const extra of ['"permissions":[],"p\\u0065rmissions":["tabs"]', '"action":{"a":0,"a" : 1}']) {
    await assert.rejects(readManifest(file(json().slice(0, -1) + ',' + extra + '}')), /^Error: duplicate$/)
  }
  await assert.rejects(readManifest(file(json().slice(0, -1) + ',"__proto__":{}}')), /^Error: invalid$/)
  await assert.rejects(readManifest(file(new Uint8Array([0xff]))), /^Error: json$/)
  await assert.rejects(readManifest(file('{"manifest_version"')), /^Error: json$/)
  await review({ description: 'escaped quotes "permissions":{ } [] are not actual keys', permissions: ['tabs'] })
})

test('only bounded, individual Files; refuse directory inputs and failed or changed reads', async () => {
  for (const bad of [file(json(), 'x.json'), file(json(), 'manifest.json', 'folder/manifest.json'),
    new Blob([json()]), { name: 'manifest.json' }]) await assert.rejects(readManifest(bad), /^Error: file$/)
  await assert.rejects(readManifest(file('')), /^Error: size$/)
  await assert.rejects(readManifest(file(' '.repeat(65537))), /^Error: size$/)
  await readManifest(file(json({ name: 'fixture' }).padEnd(65536)))
  await assert.rejects(review({ permissions: Array(65).fill('tabs') }), /^Error: size$/)
  await assert.rejects(review({ ignored: JSON.parse('['.repeat(12) + '0' + ']'.repeat(12)) }), /^Error: size$/)
  for (const slice of [() => new Blob(['']), () => { throw new Error('private') }]) {
    await assert.rejects(readManifest(Object.assign(file(json()), { slice })), /^Error: changed$/)
  }
})
