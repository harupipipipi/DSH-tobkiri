// The complete admission harness is test-only. A private, disposable Cordis
// tree with no WebServer, Session, Agent, relay, transport or real credentials.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { ledger, methods, namespace, resource } from '../src/ledger.mjs'

const modules = process.env.DSH_MODULES
assert(modules, 'Point DSH_MODULES at a trusted installation of DSH 0.3.0-rc.1 (node_modules).')
const load = name => {
  const folder = join(modules, '@deepseek-ai', name)
  const pkg = JSON.parse(readFileSync(join(folder, 'package.json')))
  assert.equal(pkg.version, name === 'cordis' ? '4.2.0' : '0.3.0-rc.1')
  return import(pathToFileURL(join(folder, 'lib/index.js')))
}
const { Context } = await load('cordis')
const Connection = await load('dsh-client-connection')
const { default: Access } = await load('dsh-api-remote-access')
const { default: Gateway } = await load('dsh-api-gateway')
const { default: Registry } = await load('dsh-typert-registry')
const { Remote, TypertRemoteService } = await load('dsh-typert-protocol')
const { identityKeyOf } = await load('dsh-experimental-liveshare-protocol')

function principal(subjectId, displayName) {
  return { kind: 'share-viewer', shareId: 'fixture-share',
    actor: { providerId: 'fixture', tenantId: 'local', subjectId, displayName } }
}
const actors = {
  ann: principal('human-1', 'Ann'),
  anna: principal('human-2', 'Anna'),
  viewer: principal('human-3', 'Tobkiri'),
}
const roster = Object.entries(actors).map(([name, principal]) => ({
  principal, label: principal.actor.displayName,
  role: name === 'ann' ? 'moderator' : name === 'anna' ? 'member' : 'reader',
}))
const fixtures = ['blue', 'green'].map(id => ({ id, members: roster }))

async function boot(file, now) {
  const ctx = new Context()
  const db = new DatabaseSync(file)
  const log = ledger(db, identityKeyOf, fixtures, now)
  const initializers = []
  class Trial extends TypertRemoteService {
    static inject = ['remoteAccess']
    constructor(ctx) {
      super(ctx, namespace)
      for (const initialize of initializers) initialize.call(this)
    }
    invokeRoom(action, roomId, payload) {
      const call = this.ctx.invocation
      // allows() alone returns true outside an invocation and for the local
      // owner. Neither is an admitted human in this fixture.
      if (call?.request.namespace !== namespace || call.request.method !== action ||
          call.peer.principal.kind !== 'share-viewer' || call.peer.signal.aborted ||
          !this.ctx.remoteAccess.allows({ kind: resource, id: roomId })) throw Error('denied')
      const value = log.run(call.peer, roomId, action, payload)
      if (action === 'consent' || action === 'approve' || action === 'withdraw') this.ctx.remoteAccess.invalidate()
      return value
    }
  }
  // Use the official ES method decorator without invoking a TS compiler.
  for (const name of methods) {
    const fn = function (roomId, payload) { return this.invokeRoom(name, roomId, payload) }
    Object.defineProperty(Trial.prototype, name, { value: fn })
    Remote(fn, { name, static: false, private: false, addInitializer: fn => initializers.push(fn) })
  }
  try {
    await ctx.plugin(Registry)
    await ctx.plugin(Access)
    await ctx.plugin(Gateway)
    await ctx.plugin(Connection)
    ctx.typert.resources.register(resource, { field: 'roomId' })
    ctx.remoteAccess.registerPolicy('share-viewer', { bindings: log.bindings })
    await ctx.plugin(Trial)
    for (const key of ['webServer', 'credentials', 'agents', 'llm', 'tools', 'liveshareShares']) {
      assert.equal(ctx.get(key), undefined)
    }

    const create = principal => ctx.connection.createPeer({ principal: structuredClone(principal), interactions: 'none' })
    const peers = Object.fromEntries(Object.entries(actors).map(([name, p]) => [name, create(p)]))
    const call = (peer, method, payload = {}, roomId = 'blue') =>
      ctx.typertGateway.invoke({ peer, namespace, method, args: { roomId, payload } })
    const status = (peer, room) => call(peer, 'status', {}, room)
    const revision = async (peer, room) => (await status(peer, room)).revision
    const fresh = async (peer, method, payload = {}, room) =>
      call(peer, method, { revision: await revision(peer, room), ...payload }, room)
    const enter = async (room = 'blue') => {
      await fresh(peers.ann, 'consent', { join: true }, room)
      const { request } = await fresh(peers.anna, 'consent', { join: true }, room)
      await fresh(peers.ann, 'approve', { request }, room)
      return revision(peers.ann, room)
    }
    const grant = (peer, enabled, room = 'blue', role) => {
      log.grant(room, peer.principal, enabled, role)
      ctx.remoteAccess.invalidate()
    }
    return { ...peers, call, fresh, status, revision, create, enter, grant,
      close: async () => { try { await ctx.fiber.dispose() } finally { db.close() } } }
  } catch (error) {
    try { await ctx.fiber.dispose() } finally { db.close() }
    throw error
  }
}

export async function exercise(run) {
  const dir = mkdtempSync(join(tmpdir(), 'group-consent-trial-'))
  const file = join(dir, 'room.sqlite')
  let current, clock = 0
  async function restart() {
    const old = current
    current = null
    await old?.close()
    current = await boot(file, () => clock)
    return current
  }
  try {
    return await run(await restart(), restart, ms => { clock += ms })
  } finally {
    try { await current?.close() } finally { rmSync(dir, { recursive: true, force: true }) }
  }
}
