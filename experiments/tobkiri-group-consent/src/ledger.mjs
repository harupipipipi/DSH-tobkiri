// Closed experiment. All principals and room assignments come from the Host
// fixture, never from a message body, display label or browser identity.
import { createHash, randomUUID } from 'node:crypto'

const digest = value => createHash('sha256').update(value).digest('hex')
const namespace = 'tobkiriConsentTrial'
export const resource = 'tobkiri-trial-room'
export const methods = ['status', 'consent', 'approve', 'withdraw', 'read', 'post', 'preview', 'confirm', 'receipts']
export { namespace }

function requireThat(pass, reason = 'denied') {
  if (!pass) throw new Error(reason)
}
function shape(obj, fields) {
  requireThat(obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === fields.length && fields.every(key => Object.hasOwn(obj, key)), 'shape')
}
const active = person => person.granted && person.state === 'active'
const captain = person => person.role === 'moderator'
function actions(person) {
  if (!person?.granted) return []
  const result = ['status']
  if (person.state === 'off') result.push('consent')
  if (person.state !== 'off') result.push('withdraw')
  if (active(person)) {
    result.push('read')
    if (captain(person)) result.push('approve')
    if (person.role !== 'reader') result.push('post', 'preview', 'confirm', 'receipts')
  }
  return result
}

function transition(room, person, state) {
  person.state = state
  person.generation = randomUUID()
  person.request = state === 'pending' ? randomUUID() : null
  // Admission is prospective. Leaving and returning cannot expose an earlier
  // membership's messages, acknowledgements or draft requests in either direction.
  person.after = room.messages.length
  room.revision++
}

function remove(room, target) {
  transition(room, target, 'off')
  if (captain(target)) {
    for (const member of room.roster) {
      if (member.state !== 'off') transition(room, member, 'off')
    }
  }
}

function receipt(row) {
  return { id: row.id, target: 'tobkiri', state: 'not-sent', messageIds: [...row.messageIds],
    actor: row.actor, roomId: row.roomId, revision: row.revision }
}

// A bounded fixture snapshot per room. Readers and writers use a single
// transaction and re-check the current member and role after Gateway admission.
export function ledger(db, identityKeyOf, fixtures, now = Date.now) {
  const pending = new Map()
  function identity(principal) {
    const actor = principal?.actor
    if (principal?.kind !== 'share-viewer' ||
        ![principal.shareId, actor?.providerId, actor?.tenantId, actor?.subjectId]
          .every(v => typeof v === 'string' && v.length > 0)) return
    return digest(JSON.stringify([principal.shareId, identityKeyOf(actor)]))
  }
  db.exec('CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, snapshot TEXT NOT NULL) STRICT')
  const get = db.prepare('SELECT snapshot FROM rooms WHERE id=?')
  const put = db.prepare('UPDATE rooms SET snapshot=? WHERE id=?')
  const add = db.prepare('INSERT OR IGNORE INTO rooms VALUES (?,?)')
  for (const { id, members } of fixtures) {
    const roster = members.map(({ principal, label, role }) => ({
      id: randomUUID(), identity: identity(principal), label, role, granted: true,
      generation: randomUUID(), state: 'off', request: null, after: 0,
    }))
    requireThat(roster.every(p => p.identity && ['reader', 'moderator', 'member'].includes(p.role)) &&
      roster.filter(captain).length === 1 && new Set(roster.map(p => p.identity)).size === roster.length)
    add.run(id, JSON.stringify({ id, roster, revision: 0, messages: [], requests: [] }))
  }

  function bindings(principal) {
    const key = identity(principal)
    if (!key) return []
    return fixtures.flatMap(({ id }) => {
      const room = JSON.parse(get.get(id).snapshot)
      const person = room.roster.find(p => p.identity === key)
      const granted = actions(person).map(method => namespace + '/' + method)
      return granted.length ? [{ role: { name: person.role, resource, actions: granted },
        resource: { kind: resource, id } }] : []
    })
  }

  function transaction(id, perform) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const row = get.get(id)
      requireThat(row)
      const room = JSON.parse(row.snapshot)
      const outcome = perform(room)
      const text = JSON.stringify(room)
      if (text !== row.snapshot) put.run(text, id)
      db.exec('COMMIT')
      return outcome
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  // Synthetic source-authority changes are available only to the test Host.
  function grant(id, principal, allow, role) {
    transaction(id, room => {
      const member = room.roster.find(p => p.identity === identity(principal))
      requireThat(member && typeof allow === 'boolean')
      if (role !== undefined) requireThat(!captain(member) && ['member', 'reader'].includes(role))
      if (member.granted !== allow || (role && member.role !== role)) {
        remove(room, member)
        member.granted = allow
        if (role) member.role = role
      }
    })
  }

  function run(peer, roomId, action, input) {
    const key = identity(peer?.principal)
    requireThat(key && peer.signal && !peer.signal.aborted)
    return transaction(roomId, room => {
      const member = room.roster.find(p => p.identity === key)
      requireThat(actions(member).includes(action))
      const { revision, messages, requests, roster } = room
      const mine = item => item.actor === member.id && item.generation === member.generation
      if (action === 'status') {
        shape(input, [])
        return { revision, roomId, memberId: member.id, label: member.label, role: member.role, state: member.state,
          ...(captain(member) && active(member) ? { roster: roster.filter(p => p.granted).map(p =>
            ({ id: p.id, label: p.label, role: p.role, state: p.state, request: p.request })) } : {}) }
      }
      requireThat(input?.revision === revision, 'stale')
      if (action === 'consent') {
        shape(input, ['revision', 'join'])
        requireThat(input.join === true)
        const lead = roster.find(captain)
        requireThat(captain(member) || active(lead))
        transition(room, member, captain(member) ? 'active' : 'pending')
        return { revision: room.revision, state: member.state, request: member.request }
      }
      if (action === 'approve') {
        shape(input, ['revision', 'request'])
        const target = roster.find(p => p.state === 'pending' && p.request === input.request)
        requireThat(target?.granted && member !== target)
        transition(room, target, 'active')
        return { revision: room.revision, memberId: target.id }
      }
      if (action === 'withdraw') {
        shape(input, ['revision', 'memberId'])
        const target = roster.find(p => p.id === input.memberId)
        requireThat(target?.granted && target.state !== 'off' && (captain(member) || member === target))
        remove(room, target)
        return { revision: room.revision }
      }
      if (action === 'post') {
        shape(input, ['revision', 'mutation', 'text'])
        const { mutation, text } = input
        requireThat(typeof mutation === 'string' && /^[a-z][a-z0-9-]{0,40}$/.test(mutation) &&
          typeof text === 'string' && text.trim() && text.length <= 320, 'shape')
        let row = messages.find(m => m.actor === member.id && m.mutation === mutation)
        if (row) requireThat(mine(row) && row.text === text, 'conflict')
        else {
          requireThat(messages.length < 128, 'limit')
          row = { id: randomUUID(), sequence: messages.length + 1, actor: member.id,
            generation: member.generation, mutation, text }
          messages.push(row)
        }
        return { id: row.id, sequence: row.sequence, actor: member.id }
      }
      if (action === 'read') {
        shape(input, ['revision', 'after'])
        // A cursor is scoped to one join generation, not a global sequence
        // number. A stale cursor cannot silently skip new-room messages.
        const cursor = seq => digest(JSON.stringify([room.id, member.generation, revision, seq]))
        let start = member.after
        if (input.after !== 0) {
          while (start <= messages.length && cursor(start) !== input.after) start++
          requireThat(start <= messages.length, 'cursor')
        }
        const visible = []
        for (const m of messages.slice(start)) {
          const author = roster.find(p => p.id === m.actor)
          if (!author || !active(author) || author.generation !== m.generation) continue
          visible.push({ id: m.id, sequence: m.sequence, actor: author.id, label: author.label, text: m.text })
        }
        return { revision, cursor: cursor(messages.length), messages: visible }
      }
      if (action === 'receipts') {
        shape(input, ['revision'])
        return requests.filter(mine).map(receipt)
      }
      if (action === 'preview') {
        shape(input, ['revision', 'targets', 'messageIds'])
        const { targets, messageIds } = input
        requireThat(Array.isArray(targets) && targets.length > 0 && targets.length <= 4, 'target')
        for (const target of targets) {
          shape(target, ['kind', 'id'])
          requireThat(target.kind === 'ai' && target.id === 'tobkiri', 'target')
        }
        requireThat(Array.isArray(messageIds) && messageIds.length > 0 && messageIds.length <= 3, 'selection')
        const selected = messages.filter(m => mine(m) && messageIds.includes(m.id))
        requireThat(selected.length === new Set(messageIds).size, 'selection')
        const ticket = randomUUID()
        pending.set(peer.id, { roomId, revision, ticket, generation: member.generation,
          ids: selected.map(m => m.id), expires: now() + 60000 })
        return { roomId, revision, ticket, target: 'tobkiri', state: 'preview-only',
          messages: selected.map(m => ({ id: m.id, text: m.text })) }
      }
      requireThat(action === 'confirm')
      shape(input, ['revision', 'ticket'])
      requireThat(typeof input.ticket === 'string')
      const operation = digest(input.ticket)
      const previous = requests.find(r => mine(r) && r.operation === operation)
      if (previous) return receipt(previous)
      const selected = pending.get(peer.id)
      requireThat(selected?.ticket === input.ticket && selected.roomId === roomId &&
        selected.revision === revision && selected.generation === member.generation && now() < selected.expires, 'expired')
      pending.delete(peer.id)
      requireThat(requests.length < 64, 'limit')
      const item = { id: randomUUID(), roomId, revision, operation, actor: member.id,
        generation: member.generation, messageIds: selected.ids }
      requests.push(item)
      return receipt(item)
    })
  }
  return { bindings, run, grant }
}
