import assert from 'node:assert/strict'
import test from 'node:test'
import { exercise } from './host.mjs'
import { walkthrough } from '../demo.mjs'

const trial = (name, scenario) => test(name, () => exercise(scenario))
const denied = work => assert.rejects(work, { code: 'remote-access/denied' })
const rejected = (work, message) => assert.rejects(work, { message })
const target = { kind: 'ai', id: 'tobkiri' }
const say = (h, peer, text, mutation, room) => h.fresh(peer, 'post', { text, mutation }, room)
const read = (h, peer, room) => h.fresh(peer, 'read', { after: 0 }, room)
const select = (h, peer, row, room) =>
  h.fresh(peer, 'preview', { targets: [target], messageIds: [row.id] }, room)
const join = async (h, peer) => {
  const { request } = await h.fresh(peer, 'consent', { join: true })
  await h.fresh(h.ann, 'approve', { request })
  return request
}

trial('no initial sharing; the member and then the moderator must each consent', async h => {
  assert.equal((await h.status(h.ann)).state, 'off')
  await denied(read(h, h.anna))
  await rejected(h.fresh(h.anna, 'consent', { join: true }), 'denied')
  await h.fresh(h.ann, 'consent', { join: true })
  await rejected(h.fresh(h.anna, 'consent', { join: false }), 'denied')
  await rejected(h.fresh(h.ann, 'approve', { request: 'unsolicited' }), 'denied')
  const { request } = await h.fresh(h.anna, 'consent', { join: true })
  assert.equal((await h.status(h.anna)).state, 'pending')
  await denied(read(h, h.anna))
  await denied(say(h, h.anna, 'Before', 'first'))
  await denied(h.fresh(h.anna, 'approve', { request }))
  await say(h, h.ann, 'Before joining', 'past')
  await h.fresh(h.ann, 'approve', { request })
  assert.deepEqual((await read(h, h.anna)).messages, [])
})

trial('the real Gateway checks the room; even an owner, another tenant or a matching label cannot claim a sender', async h => {
  await h.enter()
  const principal = h.anna.principal
  const sameName = { ...principal, actor: { ...principal.actor, subjectId: 'other' } }
  const tenant = { ...principal, actor: { ...principal.actor, tenantId: 'other' } }
  const provider = { ...principal, actor: { ...principal.actor, providerId: 'other' } }
  for (const p of [tenant, provider, sameName, { ...principal, shareId: 'other' }]) {
    await denied(h.status(h.create(p)))
  }
  await rejected(h.status(h.create({ kind: 'owner' })), 'denied')
  await rejected(h.fresh(h.anna, 'post', { text: 'Test', mutation: 'x', sender: 'Ann' }), 'shape')
  await rejected(h.fresh(h.anna, 'post', { text: 'Test', mutation: 'y', targets: [target] }), 'shape')
  assert.deepEqual((await read(h, h.ann)).messages, [])
  const relabelled = h.create({ ...principal, actor: { ...principal.actor, displayName: 'Ann' } })
  assert.equal((await h.status(relabelled)).memberId, (await h.status(h.anna)).memberId)
  assert.equal((await h.status(relabelled)).role, 'member')
})

trial('reader rights do not include speaking, selecting or approving; no extra capabilities', async h => {
  await h.enter()
  await join(h, h.viewer)
  const row = await say(h, h.ann, 'Visible', 'letter')
  assert.equal((await read(h, h.viewer)).messages[0].id, row.id)
  await denied(say(h, h.viewer, 'Unauthorized', 'read-only'))
  await denied(select(h, h.viewer, row))
  await denied(h.fresh(h.viewer, 'approve', { request: 'nothing' }))
  await rejected(h.fresh(h.anna, 'withdraw', { memberId: (await h.status(h.ann)).memberId }), 'denied')
  for (const method of ['send', 'run', 'subscribe', 'upload', 'export']) {
    await assert.rejects(h.call(h.viewer, method))
  }
})

trial('same mutation after timeout or restart is one message, concurrent senders see the same sequence', async (h, restart) => {
  await h.enter()
  const first = await say(h, h.anna, 'Test', 'nonce')
  const replay = await say(h, h.anna, 'Test', 'nonce')
  assert.deepEqual(first, replay)
  await rejected(say(h, h.anna, 'Changed', 'nonce'), 'conflict')
  const rows = await Promise.all(Array.from({ length: 20 }, (_, index) =>
    say(h, index % 2 ? h.ann : h.anna, 'Letter ' + index, 'action-' + index)))
  assert.equal(new Set(rows.map(m => m.id)).size, 20)
  const a = await read(h, h.ann)
  const b = await read(h, h.anna)
  assert.deepEqual(a.messages, b.messages)
  assert.notEqual(a.cursor, b.cursor)
  await rejected(h.fresh(h.anna, 'read', { after: a.cursor }), 'cursor')
  assert.deepEqual(a.messages.map(m => m.sequence), Array.from({ length: 21 }, (_, index) => index + 1))
  const next = await restart()
  assert.deepEqual(b, await read(next, next.anna))
  assert.deepEqual(first, await say(next, next.anna, 'Test', 'nonce'))
  assert.equal((await next.fresh(next.anna, 'read', { after: b.cursor })).messages.length, 0)
})

trial('literal, quoted, escaped, confusable, email, URL, prefix, repeated and historical mentions are inert', async (h, restart) => {
  await h.enter()
  const texts = ['@Tobkiri', '“@Tobkiri”', '\\@Tobkiri', '＠Tobkiri', '@Тobkiri', 'mail@Tobkiri',
    'https://example.invalid/@Tobkiri', '@Ann', '@Anna', '@Tobkir', '@Tobkiri @Tobkiri', '@all']
  for (const [index, text] of texts.entries()) await say(h, h.anna, text, 'm-' + index)
  assert.deepEqual((await read(h, h.ann)).messages.map(m => m.text), texts)
  const next = await restart()
  assert.deepEqual(await next.fresh(next.anna, 'receipts'), [])
  assert.deepEqual(await next.fresh(next.ann, 'receipts'), [])
})

trial('exact structured target, opt-in subset of own messages and one private unsent receipt', async (h, restart) => {
  await h.enter()
  const other = await say(h, h.ann, 'Do not include', 'm1')
  const mine = await say(h, h.anna, 'This question only', 'm2')
  await say(h, h.anna, 'Not selected', 'm3')
  await rejected(select(h, h.anna, other), 'selection')
  await rejected(h.fresh(h.anna, 'preview', { targets: [target], messageIds: [mine.id, other.id] }), 'selection')
  await rejected(h.fresh(h.anna, 'preview', { targets: [target], messageIds: [] }), 'selection')
  for (const targets of [[], [{ kind: 'human', id: 'tobkiri' }], [{ ...target, id: 'Tobkiri' }],
    [{ ...target, id: 'tob' }], [target, { ...target, id: 'unknown' }]]) {
    await rejected(h.fresh(h.anna, 'preview', { targets, messageIds: [mine.id] }), 'target')
  }
  const view = await h.fresh(h.anna, 'preview', { targets: [target, target], messageIds: [mine.id, mine.id] })
  assert.deepEqual(view.messages, [{ id: mine.id, text: 'This question only' }])
  assert.equal(view.state, 'preview-only')
  assert.deepEqual(await h.fresh(h.anna, 'receipts'), [])
  const confirmation = { ticket: view.ticket }
  await rejected(h.fresh(h.ann, 'confirm', confirmation), 'expired')
  const [result, duplicate] = await Promise.all([h.fresh(h.anna, 'confirm', confirmation), h.fresh(h.anna, 'confirm', confirmation)])
  assert.deepEqual(result, duplicate)
  assert.equal(result.actor, mine.actor)
  assert.equal(result.state, 'not-sent')
  assert.deepEqual(result.messageIds, [mine.id])
  assert.deepEqual(await h.fresh(h.ann, 'receipts'), [])
  assert.deepEqual(await h.fresh(h.anna, 'receipts'), [result])
  assert.equal((await read(h, h.ann)).messages.length, 3)
  const next = await restart()
  assert.deepEqual(await next.fresh(next.anna, 'confirm', confirmation), result)
  assert.deepEqual(await next.fresh(next.anna, 'receipts'), [result])
})

trial('room separation under one share and one principal, including cross-room cursors and previews', async h => {
  await h.enter('blue')
  const row = await say(h, h.anna, 'Blue only', 'same')
  await denied(read(h, h.anna, 'green'))
  await denied(read(h, h.anna, 'unknown'))
  await h.enter('green')
  assert.deepEqual((await read(h, h.anna, 'green')).messages, [])
  await rejected(h.fresh(h.anna, 'read', { after: 1 }, 'green'), 'cursor')
  const green = await say(h, h.anna, 'Green only', 'same', 'green')
  const blueCursor = (await read(h, h.anna)).cursor
  await rejected(h.fresh(h.anna, 'read', { after: blueCursor }, 'green'), 'cursor')
  assert.notEqual(row.id, green.id)
  await rejected(select(h, h.anna, row, 'green'), 'selection')
  const view = await select(h, h.anna, row)
  await rejected(h.fresh(h.anna, 'confirm', { ticket: view.ticket }, 'green'), 'expired')
  assert.deepEqual((await read(h, h.anna)).messages.map(m => m.text), ['Blue only'])
})

trial('withdrawal immediately stops new reads both ways; an old membership approval cannot reopen them', async (h, restart) => {
  await h.fresh(h.ann, 'consent', { join: true })
  const approval = await join(h, h.anna)
  const a = await say(h, h.ann, 'Ann active', 'x')
  const b = await say(h, h.anna, 'Anna active', 'x')
  const view = await select(h, h.anna, b)
  const prior = await h.status(h.anna)
  const before = await read(h, h.anna)
  assert.equal((await read(h, h.ann)).messages.length, 2)
  await h.fresh(h.anna, 'withdraw', { memberId: prior.memberId })
  await denied(read(h, h.anna))
  await denied(h.fresh(h.anna, 'confirm', { ticket: view.ticket }))
  await denied(say(h, h.anna, 'Late', 'late'))
  await rejected(h.call(h.ann, 'read', { revision: prior.revision, after: 0 }), 'stale')
  assert.deepEqual((await read(h, h.ann)).messages.map(m => m.id), [a.id])
  const next = await restart()
  await denied(read(next, next.anna))
  await rejected(next.fresh(next.ann, 'approve', { request: approval }), 'denied')
  const { request } = await next.fresh(next.anna, 'consent', { join: true })
  assert.notEqual(request, approval)
  await rejected(next.fresh(next.ann, 'approve', { request: approval }), 'denied')
  await next.fresh(next.ann, 'approve', { request })
  assert.deepEqual((await read(next, next.anna)).messages, [])
  await rejected(next.fresh(next.anna, 'read', { after: before.cursor }), 'cursor')
  await rejected(select(next, next.anna, b), 'selection')
  await rejected(next.fresh(next.anna, 'confirm', { ticket: view.ticket }), 'expired')
  await rejected(say(next, next.anna, 'Anna active', 'x'), 'conflict')
  await say(next, next.anna, 'New', 'y')
  assert.deepEqual((await read(next, next.ann)).messages.map(m => m.text), ['Ann active', 'New'])
})

trial('revoked upstream grant and restored grant cannot revive membership or expose a cached result', async h => {
  await h.enter()
  const row = await say(h, h.anna, 'Was visible', 'before')
  const view = await select(h, h.anna, row)
  h.grant(h.anna, false)
  await denied(h.status(h.anna))
  await denied(h.call(h.anna, 'read', { revision: view.revision, after: 0 }))
  assert.equal((await read(h, h.ann)).messages.length, 0)
  h.grant(h.anna, true)
  assert.equal((await h.status(h.anna)).state, 'off')
  await denied(read(h, h.anna))
  await join(h, h.anna)
  await rejected(h.fresh(h.anna, 'confirm', { ticket: view.ticket }), 'expired')
  assert.equal((await read(h, h.ann)).messages.length, 0)
})

trial('disposed Peer, same-person reconnect, expired preview and restart cannot commit an unconfirmed selection', async (h, restart, advance) => {
  await h.enter()
  const row = await say(h, h.anna, 'Select', 'choice')
  const preview = await select(h, h.anna, row)
  const newPeer = h.create(h.anna.principal)
  await h.anna.dispose()
  await assert.rejects(read(h, h.anna))
  await rejected(h.fresh(newPeer, 'confirm', { ticket: preview.ticket }), 'expired')
  const pending = await select(h, newPeer, row)
  advance(60001)
  await rejected(h.fresh(newPeer, 'confirm', { ticket: pending.ticket }), 'expired')
  const pending2 = await select(h, newPeer, row)
  const next = await restart()
  await rejected(next.fresh(next.anna, 'confirm', { ticket: pending2.ticket }), 'expired')
  assert.deepEqual(await next.fresh(next.anna, 'receipts'), [])
})

trial('moderator departure closes the room for all participants until fresh consent', async h => {
  await h.enter()
  await join(h, h.viewer)
  await h.fresh(h.ann, 'withdraw', { memberId: (await h.status(h.ann)).memberId })
  for (const actor of [h.ann, h.anna, h.viewer]) await denied(read(h, actor))
  await h.fresh(h.ann, 'consent', { join: true })
  await denied(read(h, h.anna))
  await denied(read(h, h.viewer))
})

trial('a concurrent downgrade blocks a pending write, revokes old approvals and requires fresh read-only consent', async h => {
  await h.enter()
  const post = await say(h, h.anna, 'Previously', 'p1')
  const pending = await select(h, h.anna, post)
  const revision = await h.revision(h.anna)
  const inFlight = h.call(h.anna, 'post', { revision, text: 'Too late', mutation: 'p2' })
  h.grant(h.anna, true, 'blue', 'reader')
  await assert.rejects(inFlight)
  await denied(read(h, h.anna))
  await join(h, h.anna)
  assert.equal((await h.status(h.anna)).role, 'reader')
  await denied(h.fresh(h.anna, 'confirm', { ticket: pending.ticket }))
  await denied(say(h, h.anna, 'Another', 'p3'))
  const row = await say(h, h.ann, 'Now visible', 'p4')
  assert.equal(row.sequence, 2)
  assert.deepEqual((await read(h, h.anna)).messages.map(m => m.id), [row.id])
})

async function script(h, restart, changeAt) {
  const answers = ['y', 'y', 'y', '3', 'y', 'n']
  const lines = []
  let next = h
  await walkthrough(h, async () => {
    if (changeAt === 'restart') await join(h, h.viewer)
    next = await restart()
    return next
  }, async prompt => {
    lines.push(prompt)
    if (changeAt === 'choice' && prompt.includes('1つ選択')) await join(h, h.viewer)
    if (changeAt === 'confirmation' && prompt.includes('試験用に記録')) await join(h, h.viewer)
    return answers.shift()
  }, line => lines.push(line))
  return { lines: lines.join('\n'), receipts: await next.fresh(next.anna, 'receipts'), next }
}

trial('CLI: rejoining hides the old receipt; number 3 identifies the visible message, not its offset', async (h, restart) => {
  await h.enter()
  const old = await say(h, h.anna, 'Earlier', 'earlier')
  const view = await select(h, h.anna, old)
  await h.fresh(h.anna, 'confirm', { ticket: view.ticket })
  await h.fresh(h.ann, 'withdraw', { memberId: (await h.status(h.ann)).memberId })
  const { lines, receipts, next } = await script(h, restart)
  const { messages } = await read(next, next.anna)
  assert.deepEqual(messages.map(m => m.sequence), [2, 3, 4])
  assert.doesNotMatch(lines, /Earlier|2 · Ann（自分）/)
  assert.match(lines, /3 · Anna（自分）/)
  assert.match(lines, /3 または 4/)
  assert.match(lines, /自分の発言 3 のみ「@Tobkiri タイトル/)
  assert.equal(receipts.length, 1)
  assert.equal(receipts[0].state, 'not-sent')
  assert.deepEqual(receipts[0].messageIds, [messages.find(m => m.sequence === 3).id])
})

for (const at of ['choice', 'confirmation']) {
  trial('CLI: roster change at ' + at + ' does not silently switch to the new revision', async (h, restart) => {
    const { lines, receipts } = await script(h, restart, at)
    assert.match(lines, /記録を中止/)
    assert.deepEqual(receipts, [])
  })
}

trial('CLI: a recorded ticket is unsent history, not a confirmation for a later roster', async (h, restart) => {
  const { lines, receipts } = await script(h, restart, 'restart')
  assert.equal(receipts.length, 1)
  assert.equal(receipts[0].state, 'not-sent')
  assert.match(lines, /再起動後：相談票 1 件。現行版 0 件、旧版 1 件。すべて未送信。/)
})
