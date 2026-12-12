// Real DSH web module loader, Models footer slot and React. Remotes are inert
// metadata fixtures only. No DSH home, account, provider, or network required.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'esbuild-wasm'
import { chromium } from 'playwright-core'

const { DSH_SOURCE, CHROMIUM } = process.env
assert(DSH_SOURCE && CHROMIUM, 'Set DSH_SOURCE to a trusted checkout and CHROMIUM to the local executable')
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const file = path => JSON.stringify(resolve(DSH_SOURCE, 'packages/client', path + '.ts'))
const app = await build({
  bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' },
  stdin: { resolveDir: process.cwd(), contents: `
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    import { ClientModuleSystem } from ${file('modules/src/client/system')}
    import { parseDshClient, parseBootManifest } from ${file('modules/src/client/manifest')}
    import { SlotCore } from ${file('ui-slots/src/client/index')}
    Object.assign(window, { React, createRoot, ClientModuleSystem, parseDshClient, parseBootManifest, SlotCore })
    window.__ModuleLoader__ = { load: registration => window.registration = registration }
  ` },
})

const browser = await chromium.launch({ executablePath: CHROMIUM })
try {
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  page.setDefaultTimeout(3000)
  const errors = []
  page.on('pageerror', e => errors.push(e.name))
  page.on('request', () => errors.push('unexpected request'))
  await page.setContent('<!doctype html><html lang="ja"><meta charset="utf-8"><div id="root"></div></html>')
  await page.addScriptTag({ content: app.outputFiles[0].text })
  await page.addScriptTag({ path: pkg.exports['./client'] })
  await page.evaluate(async pkg => {
    const id = pkg.name, rev = '101', url = '/client.js'
    const manifest = parseBootManifest({
      rev, entries: [{ id, rev, url, ...parseDshClient(id, pkg.dsh.client) }],
      batches: [{ rev, url, phase: 'application', entries: [id] }],
    })
    const target = window.__ModuleLoader__ = { mode: 'queue', pendingQueue: [] }
    const loader = new ClientModuleSystem({
      manifest, registrationTarget: target, bootstrapModule: { id: 'bootstrap', exports: {} },
      staticModules: [{ id: 'react', factory: () => React }], loadBundle: async () => target.load(window.registration),
    })
    const plugin = await loader.import(id + '/client')
    const slots = new SlotCore()
    slots.register({ name: 'root', children: { 'settings.models.footer': { kind: 'list', scope: 'root' } } }, () => null)
    const ns = 'tobkiri-key-budget-notes'
    const f = window.f = { writable: true, revision: 0, calls: [], ops: [], notes: [], events: {}, forbidden: 0 }
    const providers = {}
    const directory = []
    for (let i = 0; i < 66; i++) {
      const provider = 'provider' + i
      providers[provider] = { apiKeyEnv: 'REF_' + i }
      directory.push({ provider, displayName: 'Group ' + i, settingsNs: 'directory', settingsPath: ['providers', provider] })
    }
    providers.provider1.apiKeyEnv = 'REF_0' // Shared saved credential.
    const listen = (event, handler) => {
      f.events[event] = handler
      return () => { delete f.events[event] }
    }
    const remote = {
      $on: listen,
      llm: { async listConfigurableProviders() { return { ok: true, value: directory } } },
      credentials: {
        async describe(refs) {
          f.calls.push(refs.length)
          return { ok: true, value: Object.fromEntries(refs.map(ref => [ref, {
            configured: true, source: ref === 'REF_0' || ref === 'REF_65' ? 'file' : 'env',
            get masked() { f.forbidden++; throw Error('Unexpected preview read') },
          }])) }
        },
      },
      settings: {
        async describe() {
          return { ok: true, value: { writable: true, namespaces: [
            { ns: 'directory', value: { providers } },
            { ns, revision: f.revision, value: { notes: f.notes } },
          ] } }
        },
        async mutate(name, ops, revision) {
          if (name !== ns || revision !== f.revision || ops.length !== 1) throw Error('Wrong scope')
          if (f.conflict) return { ok: false, error: { code: 'settings/conflict' } }
          const [op] = ops
          f.ops.push(op)
          if (op.op === 'set') f.notes[Number(op.path[1])] = op.value
          else f.notes.splice(Number(op.path[1]), 1)
          f.revision++
          return { ok: true }
        },
      },
    }
    const scope = {
      remote, on: listen,
      remoteAccess: { whenAccess(action, work) {
        if (action === 'credentials/describe') { f.grant = work; return () => {} }
        return work()
      } },
      slots: { inject: (_, cb) => cb(), register: slots.register.bind(slots) },
    }
    plugin.apply({ inject: (_, cb) => cb(scope) })
    if (slots.entriesOfSlot('settings.models.footer').length || f.calls.length) throw Error('Missing access guard')
    f.grant()
    const entry = slots.entriesOfSlot('settings.models.footer')[0]
    const root = createRoot(document.getElementById('root'))
    f.render = () => root.render(React.createElement(entry.component, { useRemoteAccess: action => action === 'settings/mutate' && f.writable }))
    f.render()
  }, pkg)

  const button = name => page.getByRole('button', { name, exact: true })
  const usd = page.getByLabel('月額予算（USD）')
  const count = page.getByLabel('月間リクエスト数（件）')
  await page.getByText('Group 0 / Group 1', { exact: true }).waitFor()
  assert.equal(await button('メモを追加').count(), 2)
  assert.deepEqual(await page.evaluate(() => f.calls), [64, 1])
  await button('メモを追加').first().click()
  for (const [budget, requests] of [['0', ''], ['1.234', ''], ['1e2', ''], ['', '-1'], ['', '2.1'], ['', '9007199254740992']]) {
    await usd.fill(budget)
    await count.fill(requests)
    await button('保存').click()
    await page.getByRole('alert').waitFor()
  }
  assert.equal(await page.evaluate(() => f.ops.length), 0)
  await usd.fill('12.50')
  await count.fill('500')
  await button('保存').click()
  await page.getByText('$12.50 / 月', { exact: true }).waitFor()
  await button('メモを追加').click()
  await count.fill('42')
  await button('保存').click()
  await page.getByText('42 件 / 月', { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => f.notes), [
    { ref: 'REF_0', monthly_budget_usd: 12.5, monthly_request_limit: 500 },
    { ref: 'REF_65', monthly_request_limit: 42 },
  ])
  await button('編集').first().click()
  await usd.fill('22.80')
  await page.evaluate(() => { f.conflict = true })
  await button('保存').click()
  await page.getByText('設定が変わりました。内容をご確認ください。').waitFor()
  await page.evaluate(() => { f.conflict = false })
  await button('メモを解除').first().click()
  await button('メモを追加').waitFor()
  assert.deepEqual(await page.evaluate(() => f.notes), [{ ref: 'REF_65', monthly_request_limit: 42 }])
  await page.evaluate(() => { f.writable = false; f.render() })
  await page.getByText('読み取り専用です。').waitFor()
  assert.equal(await button('編集').count(), 0)
  assert.equal(await page.evaluate(() => f.forbidden), 0)
  assert.deepEqual(errors, [])
  console.log('PASS: official loader + slot, access gating, 64+1 refs, aliases, invalid values, revision conflict, clear one, read-only')
} finally {
  await browser.close()
}
