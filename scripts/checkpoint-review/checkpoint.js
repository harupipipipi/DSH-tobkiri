import { randomUUID, createHash } from 'node:crypto'
import { closeSync, fstatSync, lstatSync, mkdtempSync, openSync, readSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { applyHunks, parsePatch } from '@deepseek-ai/dsh-fs-patch'

// Test data, not filenames to resolve against the caller's working directory.
// There is no command, archive, image, external result or workspace input.
const example = Object.freeze({
  'intro.txt': 'タイトル: 下書き\n',
  'body.txt': '本文: 例文\n',
  'end.txt': '結び: 未確認\n',
})
export const names = Object.freeze(Object.keys(example))
const patch = `*** Begin Patch
*** Update File: intro.txt
-タイトル: 下書き
+タイトル: 試験用
*** Update File: body.txt
-本文: 例文
+本文: 例文を確認
*** Update File: end.txt
-結び: 未確認
+結び: 確認済み
*** End Patch`
const limits = Object.freeze({ files: 3, bytesEach: 128, ttlMs: 90000, executions: 0 })
const hash = value => createHash('sha256').update(value).digest('hex')
const digest = data => hash(JSON.stringify(data))
const stop = code => { throw Error(code) }
const info = path => lstatSync(path, { bigint: true })
const identity = s => [s.dev, s.ino].join(':')
const revision = s => [identity(s), s.ctimeNs, s.mtimeNs, s.size, s.mode, s.nlink].join(':')
const file = s => s.isFile() && s.nlink === 1n

function checkedDiff() {
  const operations = parsePatch(patch)
  if (operations.length !== names.length) stop('patch')
  return Object.freeze(operations.map((op, i) => {
    if (op.kind !== 'update' || op.path !== names[i] || op.moveTo !== undefined) stop('patch')
    const before = example[op.path]
    const edit = applyHunks(before, op.hunks)
    if (!edit.ok || edit.after === before || Buffer.byteLength(edit.after) > limits.bytesEach) stop('patch')
    return Object.freeze({ name: op.path, before, after: edit.after, sha256: hash(edit.after) })
  }))
}

/**
 * Create only synthetic inputs. Keep their original file descriptors alive:
 * later validations never reopen a pathname supplied by the environment.
 * The single trial JSON is itself the complete disposable three-text copy.
 */
export async function createCheckpoint(selection) {
  if (!Array.isArray(selection) || selection.length !== 3 ||
      !names.every(n => selection.includes(n))) stop('selection')
  const root = mkdtempSync(join(tmpdir(), 'dsh-checkpoint-test-'))
  const owner = identity(info(root))
  const ctx = new Context()
  const inputs = []
  const trial = join(root, 'trial.json')
  let ownedTrial
  const liveRoot = () => {
    const stat = info(root)
    if (!stat.isDirectory() || identity(stat) !== owner) stop('stale')
  }

  // Never recursively clean unknown contents or follow a replacement link.
  async function cleanup() {
    let verified = true
    try { await ctx.fiber.dispose() } catch { verified = false }
    for (const input of inputs) {
      try { closeSync(input.fd) } catch { verified = false }
    }
    const owned = inputs.map(f => [f.path, f.version])
    if (ownedTrial) owned.push([trial, ownedTrial])
    for (const [path, version] of owned) {
      try {
        liveRoot()
        const stat = info(path)
        if (!file(stat) || revision(stat) !== version) stop('replaced')
        unlinkSync(path)
      } catch { verified = false }
    }
    try { liveRoot(); rmdirSync(root) } catch { verified = false }
    return verified ? 'removed' : 'unconfirmed'
  }

  try {
    await ctx.plugin(LocalFileSystem, { cwd: root })
    for (const name of names) {
      liveRoot()
      const path = join(root, name)
      const fd = openSync(path, 'wx+', 0o600)
      const input = { name, path, fd }
      inputs.push(input)
      writeFileSync(fd, example[name])
      input.version = revision(fstatSync(fd, { bigint: true }))
    }
    const checkInputs = () => {
      liveRoot()
      for (const { name, path, fd, version } of inputs) {
        const before = info(path)
        if (!file(before) || revision(before) !== version) stop('stale')
        const expected = Buffer.from(example[name])
        const bytes = Buffer.alloc(expected.length + 1)
        if (readSync(fd, bytes, 0, bytes.length, 0) !== expected.length ||
            !expected.equals(bytes.subarray(0, -1)) ||
            revision(fstatSync(fd, { bigint: true })) !== version || revision(info(path)) !== version) stop('stale')
      }
    }
    checkInputs()
    const target = await ctx.fs.resolve('trial.json')
    const seed = JSON.stringify(example)
    const initial = await ctx.fs.writeText(target, seed, { kind: 'createIfAbsent' })
    async function trackTrial(outcome, text) {
      liveRoot()
      const stat = info(trial)
      if (!file(stat) || stat.size !== BigInt(Buffer.byteLength(text))) stop('stale')
      const current = await ctx.fs.stat(target)
      liveRoot()
      if (current?.type !== 'file' || current.version !== outcome.version || outcome.after !== text ||
          revision(info(trial)) !== revision(stat)) stop('stale')
      ownedTrial = revision(stat)
    }
    await trackTrial(initial, seed)
    const checkBase = () => {
      checkInputs()
      const stat = info(trial)
      if (!file(stat) || revision(stat) !== ownedTrial) stop('stale')
    }

    const manifest = Object.freeze(inputs.map(({ name, version }) => Object.freeze({
      name, generation: hash(version), sha256: hash(example[name]), bytes: Buffer.byteLength(example[name]),
    })))
    const plan = Object.freeze({
      run: randomUUID(), operation: 'offline-three-text-fixture-v1', recipe: hash(patch),
      base: digest(manifest), manifest, limits, expires: Date.now() + limits.ttlMs,
    })
    const planId = digest(plan)
    const control = new AbortController()
    const deadline = performance.now() + limits.ttlMs
    let state = 'pending', review, active, closing
    function checkTime() {
      if (Date.now() >= plan.expires || performance.now() >= deadline) stop('expired')
      if (control.signal.aborted) stop('cancelled')
    }
    function permit(code, expected) {
      checkTime()
      if (code !== expected) stop('not-confirmed')
      checkBase()
    }

    function preview(code) {
      if (state !== 'pending') stop('not-pending')
      try {
        permit(code, 'preview ' + planId)
        const changes = checkedDiff()
        review = Object.freeze({ run: plan.run, planId, changes, digest: digest([planId, changes]) })
        state = 'review'
        return review
      } catch (e) {
        state = 'blocked'
        throw e
      }
    }

    async function publish(candidate, code) {
      let dispatched = false
      try {
        if (candidate !== review || candidate.run !== plan.run || candidate.planId !== planId ||
            digest([planId, candidate.changes]) !== candidate.digest) stop('foreign-result')
        permit(code, 'copy ' + candidate.digest)
        const copy = Object.fromEntries(candidate.changes.map(c => [c.name, c.after]))
        const text = JSON.stringify(copy)
        // All three entries are one version-guarded write in private scratch.
        // No sequence of patchText calls ever targets the original files.
        dispatched = true
        const outcome = await ctx.fs.writeText(target, text,
          { kind: 'replaceIfVersion', version: initial.version }, control.signal)
        if (outcome.operation !== 'update' || outcome.before !== seed) stop('unconfirmed')
        await trackTrial(outcome, text)
        checkInputs()
        checkTime()
        state = 'copied'
        return Object.freeze({ run: plan.run, review: candidate.digest, sha256: hash(text), state })
      } catch (e) {
        if (dispatched && e.code === 'FS_STALE_VERSION') {
          state = 'blocked'
          stop('stale')
        }
        state = dispatched ? 'unconfirmed' : 'blocked'
        if (dispatched) stop(state)
        throw e
      }
    }
    function apply(candidate, code) {
      if (state !== 'review') return Promise.reject(Error('not-in-review'))
      state = 'publishing'
      active = publish(candidate, code)
      return active
    }
    function cancel() {
      control.abort()
      if (state === 'pending' || state === 'review') state = 'cancelled'
    }
    function close() {
      cancel()
      return closing ??= Promise.allSettled(active ? [active] : []).then(cleanup)
    }
    return Object.freeze({ root, plan, planId, preview, apply, cancel, close, get state() { return state } })
  } catch {
    const status = await cleanup()
    stop('fixture-unavailable; cleanup=' + status)
  }
}
