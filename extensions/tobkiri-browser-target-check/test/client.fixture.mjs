// Transport substitute used ONLY by the pinned lifecycle test.
// No import of a real client, child process, network or browser.
import assert from 'node:assert/strict'
export const attempts = []
export function Config(value) {
  assert.equal(value.command, '')
  assert.deepEqual(value.args, [])
  assert.equal(value.reconnect.enabled, false)
  assert.equal(value.failOnStartupError, true)
  return value
}
export class McpClientHost {
  constructor(ctx) { this.ctx = ctx }
  mount(options) {
    const entry = { server: options.serverName, closed: false, ...Promise.withResolvers() }
    attempts.push(entry)
    this.ctx.effect(() => () => { entry.closed = true })
    return { ready: entry.promise }
  }
}
