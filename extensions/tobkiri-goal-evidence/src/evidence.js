import { createHash } from 'node:crypto'

export const toolName = 'tobkiri_goal_check_json'
export class Refusal extends Error {}
export function requireThat(ok, code = 'INVALID') {
  if (!ok) throw new Refusal(code)
}
export const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k))
export const digest = text => createHash('sha256').update(text, 'utf8').digest('hex')
const identifier = s => typeof s === 'string' && /^[a-zA-Z][a-zA-Z0-9._-]{0,47}$/.test(s)
export const label = (s, max) => typeof s === 'string' && s.isWellFormed() &&
  !!s.trim() && s.length <= max && !/[\x00-\x1f]/.test(s)

export function criterion(input) {
  requireThat(exact(input, ['id', 'requirement', 'fixture', 'field', 'expected', 'limit']))
  const { id, requirement, fixture, field, expected, limit } = input
  requireThat(identifier(id) && label(requirement, 180) && Number.isInteger(limit) && limit > 0 && limit <= 8)
  if (fixture === 'human') requireThat(field === '' && expected === '')
  else {
    requireThat(identifier(field) && !['constructor', 'prototype'].includes(field))
    if (fixture === 'array-count') requireThat(Number.isInteger(expected) && expected >= 0 && expected <= 500)
    else requireThat(fixture === 'exact-text' && label(expected, 100))
  }
  const plan = { id, requirement, fixture, field, expected, limit }
  return Object.freeze({ ...plan, planHash: digest(JSON.stringify(['fixture/1', plan])) })
}

export function version(input) {
  requireThat(typeof input === 'string' && input.isWellFormed() && Buffer.byteLength(input) <= 16 * 1024)
  return input.trim() ? digest(input) : null
}

// Count object keys after parsing and compare with every ':' outside JSON
// strings. A duplicate (including an escaped spelling) is never last-wins.
function document(text) {
  let value
  try { value = JSON.parse(text) } catch { return }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  let expected = 0
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|:/g)) if (token === ':') expected++
  const pending = [[value, 0]]
  let count = 0
  while (pending.length) {
    const [entry, depth] = pending.pop()
    if (depth > 12 || ++count > 2048) return
    if (typeof entry === 'string' && !entry.isWellFormed()) return
    if (typeof entry === 'number' && !Number.isFinite(entry)) return
    if (!entry || typeof entry !== 'object') continue
    const keys = Object.keys(entry)
    if (!Array.isArray(entry)) expected -= keys.length
    for (const key of keys) {
      if (!key.isWellFormed()) return
      pending.push([entry[key], depth + 1])
    }
  }
  if (expected === 0) return value
}

// No code, selectors, paths, transport or access to the outside world. Every
// invocation starts with a fresh parse, never an earlier attempt's value.
export function observe(plan, text) {
  if (!version(text)) return { verdict: 'unknown', reason: 'no-version' }
  if (plan.fixture === 'human') return { verdict: 'unknown', reason: 'review' }
  const data = document(text)
  if (!data) return { verdict: 'unknown', reason: 'unreadable' }
  if (!Object.hasOwn(data, plan.field)) return { verdict: 'fail', reason: 'missing' }
  const actual = data[plan.field]
  if (plan.fixture === 'array-count') {
    if (!Array.isArray(actual)) return { verdict: 'fail', reason: 'type' }
    return { verdict: actual.length === plan.expected ? 'pass' : 'fail', reason: 'count', count: actual.length }
  }
  requireThat(plan.fixture === 'exact-text')
  if (typeof actual !== 'string') return { verdict: 'fail', reason: 'type' }
  const equal = actual === plan.expected
  return { verdict: equal ? 'pass' : 'fail', reason: equal ? 'equal' : 'different' }
}

export function controls(plan) {
  requireThat(plan.fixture !== 'human')
  const value = plan.fixture === 'array-count' ? Array(plan.expected).fill(0) : plan.expected
  return [JSON.stringify({ [plan.field]: value }), '{}']
}

export function pilot(plan) {
  const [good, bad] = controls(plan)
  const positive = observe(plan, good)
  const negative = observe(plan, bad)
  return { verdict: positive.verdict === 'pass' && negative.verdict === 'fail' ? 'pass' : 'unknown',
    reason: 'controls', positive: positive.verdict, negative: negative.verdict }
}

// Never search backwards for any successful call of this tool. The caller
// supplies only the latest server-owned attempt for this criterion. Missing
// or inconsistent receipts fail shut even when a DSH call returned success.
export function judge(ref, plan, artifactHash, latest) {
  if (typeof artifactHash !== 'string' || !/^[a-f0-9]{64}$/.test(artifactHash)) return 'unknown'
  if (!latest) return 'not-run'
  const { attemptId, callId, proof, observation } = latest
  if (latest.kind !== 'trial' || latest.sessionId !== ref.sessionId || latest.goalId !== ref.goalId ||
    latest.revision !== ref.revision || latest.turn !== ref.turn || latest.criterionId !== plan.id || latest.planHash !== plan.planHash ||
    latest.artifactHash !== artifactHash || latest.tool !== toolName || latest.invocation !== 'ok' ||
    !identifier(attemptId) || !identifier(callId) || !observation || plan.fixture === 'human') return 'unknown'
  if (proof !== fingerprint(latest)) return 'unknown'
  const { verdict, reason } = observation
  if (verdict === 'fail') return 'fail'
  if (verdict !== 'pass') return 'unknown'
  const valid = plan.fixture === 'array-count' ? reason === 'count' && observation.count === plan.expected :
    plan.fixture === 'exact-text' && reason === 'equal'
  return valid ? 'pass' : 'unknown'
}

export function fingerprint(attempt) {
  const { sessionId, goalId, revision, round, turn, cursor, open, kind, criterionId, planHash, artifactHash,
    tool, attemptId, callId, observation } = attempt
  return digest(JSON.stringify(['receipt/1', sessionId, goalId, revision, round, turn, cursor, open, kind,
    criterionId, planHash, artifactHash, tool, attemptId, callId, observation]))
}
