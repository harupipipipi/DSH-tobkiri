import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../recipes.mjs', import.meta.url))
const source = join(dirname(cli), 'recipes')
const meeting = 'tobkiri-meeting-actions'
const read = path => readFileSync(path, 'utf8')
const sample = name => JSON.parse(read(join(source, 'tobkiri-' + name, 'references', 'example.json')))
function scratch(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'recipes-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
function run(args, entry = cli) {
  const result = spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8' })
  if (result.error) throw result.error
  return result
}
function ok(args) {
  const { status, stdout, stderr } = run(args)
  assert.equal(status, 0, stderr)
  return stdout
}

test('list is metadata only; preview and create select one bundle, not the entire library', t => {
  const root = scratch(t)
  const names = readdirSync(source).sort()
  const list = ok(['list'])
  assert.deepEqual(list.trim().split('\n').map(row => row.split('\t')[0]), names)
  assert.doesNotMatch(list, /必要入力|引き渡し候補|synthetic|github\.com/)
  const preview = ok(['preview', meeting, '--root', root])
  assert.ok(preview.includes(join(root, meeting)))
  assert.ok(preview.includes(read(join(source, meeting, 'SKILL.md'))))
  assert.ok(preview.includes(read(join(source, meeting, 'references', 'example.json'))))
  assert.doesNotMatch(preview, /tobkiri-sop-extraction/)
  assert.deepEqual(readdirSync(root), [])
  ok(['create', meeting, '--root', root])
  assert.notEqual(run(['preview', meeting, '--root', root]).status, 0)
  assert.ok(ok(['preview', meeting]).includes('references/example.json'))
  assert.deepEqual(readdirSync(root), [meeting])
  const dest = join(root, meeting)
  assert.deepEqual(readdirSync(dest).sort(), ['SKILL.md', 'references'])
  assert.deepEqual(readdirSync(join(dest, 'references')), ['example.json'])
  for (const part of ['SKILL.md', 'references/example.json']) {
    assert.equal(read(join(dest, part)), read(join(source, meeting, part)))
  }
})

test('all templates are inert standard Skills covering the 41 source PRs, including post-checklist groups', () => {
  assert.match(ok(['check']), /^23 /)
  const refs = new Set()
  for (const name of readdirSync(source)) {
    const dir = join(source, name)
    assert.deepEqual(readdirSync(dir).sort(), ['SKILL.md', 'references'])
    assert.deepEqual(readdirSync(join(dir, 'references')), ['example.json'])
    const skill = read(join(dir, 'SKILL.md')).replaceAll('\r\n', '\n')
    assert.equal(skill.split('\n')[1], 'name: ' + name)
    assert.match(skill, /Office・検索・メモリ・送信/)
    assert.doesNotMatch(skill, /!\[|<script|<iframe|file:\/\//i)
    for (const match of skill.matchAll(/github\.com\/harupipipipi\/tobkiri\/pull\/(\d+)/g)) refs.add(Number(match[1]))
    const example = read(join(dir, 'references/example.json'))
    assert.doesNotMatch(example, /https?:\/\/|@|\/Users\/|\/home\/|Bearer |BEGIN PRIVATE KEY/)
    assert.equal(JSON.parse(example).synthetic, true)
    assert.equal(JSON.parse(example).handoff.status, '未実行')
  }
  assert.deepEqual([...refs].sort((a, b) => a - b), [
    163, 164, 165, 166, 169, 170, 171, 172, 173, 174, 177, 179, 180, 181, 182, 183, 184,
    185, 186, 191, 192, 193, 194, 202, 204, 205, 206, 207, 208, 209, 210, 211, 212, 213,
    214, 215, 217, 218, 219, 220, 365,
  ])
})

test('examples retain uncertainties instead of inventing an owner decision or execution result', () => {
  const meeting = sample('meeting-actions')
  for (const row of [...meeting.output.decisions, ...meeting.output.open]) assert.ok(meeting.input.spans[row.source])
  for (const action of meeting.output.actions) {
    assert.ok(action.owner)
    assert.equal(action.due_date_confidence, 'missing')
    assert.equal(action.due_date, null)
    for (const id of action.source_evidence_ids) assert.ok(meeting.input.spans[id])
  }
  const sop = sample('sop-extraction')
  assert.ok(sop.input.basis && sop.input.redactions.length)
  assert.ok(sop.input.events[sop.output.steps[0].source])
  assert.equal(sop.output.approval.reference, null)
  assert.equal(sop.output.state, '草稿')
  const ledger = sample('evidence-ledger').output
  assert.ok(ledger.ledger[0].contradicts.length && ledger.missing_claim_ids.length)
  assert.equal(ledger.verified_export_allowed, false)
  const survey = sample('customer-research')
  assert.equal(survey.output.eligible_count, 2)
  assert.doesNotMatch(JSON.stringify(survey.output), /P2/)
  assert.equal(sample('form-review').output.receipt, null)
  assert.equal(sample('release-incident').output.release, '保留')
  assert.equal(sample('experiment-design').output.decision, '設計のみ・未判定')
})

test('requires a safe explicit destination and refuses traversal, overwrite and flat-file collisions', t => {
  const root = scratch(t)
  for (const args of [['create', meeting], ['create', meeting, '--root', '.'],
    ['create', meeting, '--root', join(root, 'missing')], ['create', meeting, '--root', root + '/..'],
    ['create', '../' + meeting, '--root', root], ['create', 'tobkiri-unknown', '--root', root],
    ['create', meeting, '--root', root, '--force']]) {
    assert.notEqual(run(args).status, 0)
  }
  assert.deepEqual(readdirSync(root), [])
  const name = join(root, meeting)
  writeFileSync(name + '.md', 'keep')
  assert.notEqual(run(['create', meeting, '--root', root]).status, 0)
  assert.deepEqual(readdirSync(root), [meeting + '.md'])
  assert.equal(read(name + '.md'), 'keep')
  rmSync(name + '.md')
  mkdirSync(name)
  writeFileSync(join(name, 'SKILL.md'), 'owned')
  assert.notEqual(run(['create', meeting, '--root', root]).status, 0)
  assert.equal(read(join(name, 'SKILL.md')), 'owned')
})

test('symlinks in destination paths cannot redirect a write', t => {
  const root = scratch(t)
  const elsewhere = scratch(t)
  const link = join(root, 'linked')
  mkdirSync(join(elsewhere, 'child'))
  symlinkSync(elsewhere, link, 'junction')
  symlinkSync(elsewhere, join(root, meeting), 'junction')
  for (const target of [link, join(link, 'child'), root]) {
    assert.notEqual(run(['create', meeting, '--root', target]).status, 0)
  }
  assert.deepEqual(readdirSync(elsewhere), ['child'])
  assert.deepEqual(readdirSync(join(elsewhere, 'child')), [])
})

test('concurrent creates have one owner and leave neither staging files nor partial data', async t => {
  const root = scratch(t)
  const launch = () => promisify(execFile)(process.execPath, [cli, 'create', meeting, '--root', root])
  const outcomes = await Promise.allSettled([launch(), launch()])
  assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 1)
  assert.deepEqual(readdirSync(join(root, meeting)).sort(), ['SKILL.md', 'references'])
  assert.equal(read(join(root, meeting, 'SKILL.md')), read(join(source, meeting, 'SKILL.md')))
})

test('missing example fields or a non-synthetic example fail before creating anything', t => {
  const copy = scratch(t), root = scratch(t)
  const entry = join(copy, 'recipes.mjs')
  cpSync(cli, entry)
  cpSync(join(source, meeting), join(copy, 'recipes', meeting), { recursive: true })
  const example = join(copy, 'recipes', meeting, 'references', 'example.json')
  for (const change of [e => delete e.input.spans, e => { e.synthetic = false }, e => { e.handoff.status = '送信済' }]) {
    const data = sample('meeting-actions')
    change(data)
    writeFileSync(example, JSON.stringify(data))
    assert.equal(run(['list'], entry).status, 0) // metadata only
    assert.notEqual(run(['create', meeting, '--root', root], entry).status, 0)
    assert.deepEqual(readdirSync(root), [])
  }
})
