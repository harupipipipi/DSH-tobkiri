// Compose an isolated Native registry, real DSH one-shot approvals, and one
// memory-only Session. No installed profile, model, Host server or user state.
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { join, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { attach } from '../src/adapter.mjs'
import { memoryWorker } from '../src/worker.mjs'
import { tool, target, version } from '../src/protocol.mjs'

const prefix = process.env.DSH_RUNTIME
if (!prefix) throw Error('Set DSH_RUNTIME to the local, trusted 0.3.0-rc.1 npm prefix')
const from = createRequire(join(resolve(prefix), 'node_modules/@deepseek-ai/dsh/package.json'))
async function load(name) {
  const full = '@deepseek-ai/' + name
  if (name.startsWith('dsh-') && JSON.parse(readFileSync(from.resolve(full + '/package.json'), 'utf8')).version !== '0.3.0-rc.1') {
    throw Error('Unexpected DSH version')
  }
  return import(pathToFileURL(from.resolve(full)))
}

export const optIn = { enabled: true, target, version, allow: [tool] }

export async function fixture({ answer, config, worker = memoryWorker() } = {}) {
  const { Context } = await load('cordis')
  const { defineTool } = await load('dsh-tools')
  const { createScope, scopeOf } = await load('dsh-scope')
  const { buildSessionHeader, SessionId, checkSessionLog } = await load('dsh-session')
  const { ArraySessionData, SessionDataService } = await load('dsh-session-data')
  class Memory extends SessionDataService {
    async createData(header) {
      const log = checkSessionLog(header.id, header, [], 0, 'snapshot')
      return new ArraySessionData(log, this)
    }
    async open() { throw Error('No stored sessions') }
  }
  const ctx = new Context()
  try {
    await ctx.plugin(Memory)
    for (const pkg of ['session-store', 'session-projection', 'system-prompt', 'tools', 'user-approval']) {
      await ctx.plugin((await load('dsh-' + pkg)).default)
    }
    await ctx.plugin(await load('dsh-tool-registry-native'))
    const data = await ctx.sessionData.create(buildSessionHeader(SessionId('memory-quote-114')), {})
    const session = ctx.sessions.prepare(data, { mode: 'create' })
    const leave = ctx.sessions.enter(session)
    ctx.sessions.announce(session)
    session.append('turn/start', { turn: 1 })
    const owner = { session }
    let scope
    await ctx.plugin(Object.assign(inner => { scope = createScope(inner, owner) }, {
      inject: ['sessions', 'approval', 'tools'],
    }))
    const decisions = []
    ctx.on('session/event', (subject, event) => {
      if (subject === session && event.type === 'approval/decided') decisions.push(event.data.outcome)
    })
    if (answer) scope.ctx.on('approval/request', async req => {
      if (req.agent !== owner || req.toolName !== tool) return 'rejected'
      return answer(req)
    })
    const instance = attach(scope.ctx, { owner, defineTool, scopeOf, worker }, config)
    return {
      ctx, owner, session, instance, decisions,
      async invoke(args, { name = tool, id = crypto.randomUUID(), signal = new AbortController().signal,
        agent = owner } = {}) {
        const batch = await ctx.tools.execute({
          agent, signal, calls: [{ type: 'tool-call', id, name, arguments: JSON.stringify(args) }],
        })
        return batch.results[0].result
      },
      async close() {
        await scope.dispose()
        leave()
        await data.close()
        await ctx.fiber.dispose()
      },
    }
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}
