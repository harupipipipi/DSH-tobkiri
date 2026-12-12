import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import * as plugin from '../index.js'

test('Cordis injection, query and disposal during a refresh', async t => {
  const root = mkdtempSync(join(tmpdir(), 'workspace-host-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const workspace = join(root, 'workspace')
  const storage = join(root, 'private')
  mkdirSync(workspace)
  mkdirSync(storage, { mode: 0o700 })
  writeFileSync(join(workspace, 'note.md'), '雨上がりの浜辺')
  const ctx = new Context()
  const provider = ctx.plugin(plugin)
  let service
  const consumer = ctx.plugin({
    name: 'text-index-consumer', inject: ['tobkiriWorkspaceTextIndex'],
    apply(c) { service = c.tobkiriWorkspaceTextIndex },
  })
  await setImmediate()
  const selected = service.select({ profileId: 'demo', workspace, storage, files: ['note.md'], authorize: () => true })
  assert.equal((await selected.refresh()).added, 1)
  assert.equal(selected.search('雨上がり').hits[0].path, 'note.md')
  const pending = selected.refresh()
  await provider.dispose()
  assert.equal((await pending).state, 'closed')
  assert.equal(selected.search('雨上がり').state, 'closed')
  assert.equal(ctx.get('tobkiriWorkspaceTextIndex'), undefined)
  assert.throws(() => service.select({}), { code: 'CLOSED' })
  await consumer.dispose()
})
