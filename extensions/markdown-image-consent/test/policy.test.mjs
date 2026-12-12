import { test } from 'node:test'
import assert from 'node:assert/strict'
import { imagePolicy } from '../policy.mjs'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { build, renderBundle } from '../build.mjs'

const policy = imagePolicy()
const page = 'https://dsh.example'
const destination = 'https://media.example/photo?one=ok'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWMwLr6LFTEMpAQAJCFIkaZ3FMsAAAAASUVORK5CYII=', 'base64')
const jpeg = Buffer.from('/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAACAAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJ4ByFP/2Q==', 'base64')
const webp = Buffer.from('UklGRjoAAABXRUJQVlA4IC4AAADwAQCdASoDAAIAAUAmJaACdLoB+AAEgwAA/uLgv/PTNeYP8nP/n5l8t++MwAAA', 'base64')

function simulated(body, mime = 'image/png', headers = {}) {
  return new Response(body, { headers: { 'content-type': mime, ...headers } })
}
function read(response) {
  return policy.request(destination, new AbortController().signal, page, async () => response)
}

test('normalizes the actual target, stripping only the fragment', () => {
  assert.deepEqual(policy.destination('HTTPS://Media.Example:443/test/../photo?one=ok#top', page),
    { origin: 'https://media.example', href: destination })
  assert.equal(policy.destination('https://例.example/', page).origin, 'https://xn--fsq.example')
})

test('local names, IPs, credentials, ambiguous or overlong input cannot reach the request stub', async () => {
  let calls = 0
  for (const value of [
    'http://media.example/x', 'https://localhost/x', 'https://private.local/x', 'https://machine/x',
    'https://192.0.2.1/x', 'https://[::1]/x', 'https://127.0.0.1/x', 'https://intranet.internal/x',
    'https://name@media.example/x', 'https://media.example:8443/x', 'https://media.example./x',
    page + '/api/file', '//media.example/image', 'file:///fixture.png', 'data:image/png,',
    'blob:placeholder', 'not a URL', 'https://media.example/' + 'b'.repeat(2048),
  ]) {
    assert.equal(policy.destination(value, page).href, undefined)
    await assert.rejects(policy.request(value, new AbortController().signal, page, () => { calls++ }))
  }
  assert.equal(policy.destination(destination, 'http://media.example:9000').href, undefined)
  assert.equal(calls, 0)
})

test('only an explicit request uses CORS, no cookies, referrer, redirects or cache', async () => {
  const signal = new AbortController().signal
  const blob = await policy.request(destination, signal, page, async (url, options) => {
    assert.equal(url, destination)
    assert.deepEqual(options, { signal, mode: 'cors', credentials: 'omit', cache: 'no-store',
      referrerPolicy: 'no-referrer', redirect: 'error' })
    return simulated(png)
  })
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()), png)
})

test('only bounded raster bytes matching declared type are passed on to the decoder', async () => {
  for (const [bytes, mime] of [[png, 'image/png'], [jpeg, 'image/jpeg'], [webp, 'image/webp']]) {
    assert.equal((await read(simulated(bytes, mime))).type, mime)
  }
  const huge = Buffer.from(png)
  huge.writeUInt32BE(5000, 16)
  huge.writeUInt32BE(5000, 20)
  for (const denied of [
    simulated(png, 'image/jpeg'), simulated(png, 'image/svg+xml'), simulated(new Uint8Array(512)),
    simulated(png.subarray(0, 32)), simulated(huge), simulated(png, 'text/plain'),
    simulated(png, 'image/png', { 'content-length': '6000000' }),
    simulated(new Uint8Array(5 * 1024 * 1024 + 1)),
  ]) await assert.rejects(read(denied))
})

test('network failure, status, redirected or mismatching destination never return image bytes', async () => {
  await assert.rejects(read(new Response(null, { status: 404 })))
  await assert.rejects(read(Object.defineProperty(simulated(png), 'redirected', { value: true })))
  await assert.rejects(read(Object.defineProperty(simulated(png), 'url', { value: destination + '2' })))
  await assert.rejects(policy.request(destination, new AbortController().signal, page,
    async () => { throw new Error('Offline fixture') }))
})

test('an unrecognized renderer is never patched partially', () => {
  assert.throws(() => renderBundle(''), /Unexpected Markdown renderer/)
  assert.throws(() => renderBundle('function renderImage(url,alt,key,context){}'), /Unexpected Markdown renderer/)
})

test('a different version or CLI digest cannot generate a launch overlay', () => {
  const root = mkdtempSync(join(tmpdir(), 'tobkiri-image-build-'))
  try {
    mkdirSync(join(root, 'lib'))
    const input = join(root, 'lib/bin.js')
    writeFileSync(input, '// inert fixture')
    const out = join(root, 'output')
    for (const version of ['0.3.0', '0.3.0-rc.1']) {
      writeFileSync(join(root, 'package.json'), JSON.stringify({ version, name: '@deepseek-ai/dsh' }))
      assert.throws(() => build(input, out), /DSH/)
      assert.equal(existsSync(out), false)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})
