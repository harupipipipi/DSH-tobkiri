// Data in, review handoff out. Only explicit CLI bindings (not document or
// request fields) designate local files. This is not a search or policy engine.
import { createHash } from 'node:crypto'
import { createReadStream, lstatSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

const LIMIT = 256 * 1024
const present = s => typeof s === 'string' && s.trim().length > 0
const observation = s => present(s) && s.length <= 512 && /[\p{L}\p{N}]/u.test(
  s.replace(/\[[^\]]*\]\(https?:\/\/[^)]*\)/gi, '').replace(/https?:\/\/\S+/gi, ''),
)
const id = s => typeof s === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(s)
const digest = text => createHash('sha256').update(text).digest('hex')
function requireInput(ok, message) {
  if (!ok) throw new Error(message)
}

async function read(stream) {
  const chunks = []
  let size = 0
  for await (const bytes of stream) {
    size += bytes.length
    if (size > LIMIT) throw new Error('Input exceeds 256 KiB')
    chunks.push(bytes)
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
}

async function localFile(path) {
  // Keep normal workspace approvals. Reject escapes, devices and symlinks,
  // including symlinks that point back inside the workspace.
  requireInput(path && !isAbsolute(path) && !path.includes(':'), 'Invalid binding')
  let current = '.'
  for (const part of path.split(/[\\/]/)) {
    requireInput(part !== '..', 'Invalid binding')
    current = join(current, part)
    requireInput(!lstatSync(current).isSymbolicLink(), 'Invalid binding')
  }
  requireInput(lstatSync(current).isFile(), 'Not a regular file')
  return read(createReadStream(current))
}

async function build(input, args) {
  const { work, goal, search, sources = [], decisions = [] } = input
  requireInput(present(goal), 'goal is required')
  if (work === 'routine') return { state: 'skipped', goal }
  requireInput(['new-design', 'unfamiliar', 'experience'].includes(work), 'Choose work type')
  requireInput(['available', 'unavailable', 'unused'].includes(search), 'Specify search availability')
  requireInput(Array.isArray(sources) && sources.length <= 12, 'At most 12 sources')
  requireInput(Array.isArray(decisions), 'decisions must be an array')

  const files = new Map()
  for (const arg of args) {
    const key = arg.slice(0, arg.indexOf('='))
    requireInput(arg.includes('=') && id(key) && !files.has(key), 'Use unique id=relative-path bindings')
    files.set(key, arg.slice(key.length + 1))
  }
  const materials = new Map()
  for (const { id: key, kind, label, review, text, unavailable } of sources) {
    requireInput(id(key) && !materials.has(key) && present(label), 'Each source needs a unique id and label')
    requireInput(['provided', 'web'].includes(kind), 'Choose provided or web')
    if (kind === 'web') {
      const url = new URL(label)
      requireInput(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password, 'Invalid web label')
    }
    const path = files.get(key)
    files.delete(key)
    requireInput(path === undefined || text === undefined, 'Choose file or text, not both')
    requireInput(!unavailable || (text === undefined && path === undefined), 'Conflicting availability')
    let body = text
    if (path !== undefined) {
      try { body = await localFile(path) } catch { body = undefined }
    }
    const source = { id: key, label, kind }
    if (present(body)) {
      Object.assign(source, { via: path === undefined ? 'supplied-text' : 'file', path, sha256: digest(body), review })
    } else {
      source.unavailable = present(unavailable) ? unavailable : 'No readable UTF-8 material within limits'
    }
    materials.set(key, { source, body })
  }
  requireInput(files.size === 0, 'Unmatched material binding')

  const gaps = []
  const handoff = []
  if (decisions.length === 0) gaps.push({ question: goal, missing: ['Name the design question that needs evidence'] })
  for (const { question, evidence = [], change, method, pass, assumption } of decisions) {
    requireInput(present(question) && Array.isArray(evidence), 'Name each question and list its evidence')
    const missing = []
    const findings = []
    for (const { source, quote, principle, conditions, avoid, adopt, reason } of evidence) {
      const m = materials.get(source)
      const start = present(m?.body) && observation(quote) ? m.body.indexOf(quote) : -1
      if (start === -1) {
        missing.push('Missing or unmatched observation: ' + source)
        continue
      }
      if (![m.source.review, principle, conditions, avoid, reason].every(present) || typeof adopt !== 'boolean') {
        missing.push('Assess fit, principle, conditions, failure and adoption reason: ' + source)
        continue
      }
      // Cite the observed span without echoing untrusted document text into the plan.
      const line = m.body.slice(0, start).split(/\r\n?|\n/).length
      findings.push({ source, line, quoteSha256: digest(quote), principle, conditions, avoid, adopt, reason })
    }
    const adopted = findings.some(f => f.adopt)
    if (!adopted && !present(assumption)) missing.push('Need applicable evidence or an explicit reversible assumption')
    if (![change, method, pass].every(present)) missing.push('Specify the design change, evaluation method and pass condition')
    if (missing.length) gaps.push({ question, missing: [...new Set(missing)] })
    else handoff.push({ question, findings, assumption: present(assumption) ? assumption : undefined, change, method, pass })
  }
  const state = gaps.length ? 'needs_input' : handoff.some(d => d.assumption) ? 'provisional' : 'ready_for_review'
  return { state, goal, search, sources: [...materials.values()].map(m => m.source), gaps, handoff }
}

try {
  const input = JSON.parse(await read(process.stdin))
  console.log(JSON.stringify(await build(input, process.argv.slice(2)), null, 2))
} catch (error) {
  // Avoid disclosing the original JSON or material in parser diagnostics.
  const message = error instanceof SyntaxError || error instanceof TypeError ? 'Invalid UTF-8 or request structure' : error.message
  console.error(JSON.stringify({ state: 'invalid_request', message }))
  process.exitCode = 2
}
