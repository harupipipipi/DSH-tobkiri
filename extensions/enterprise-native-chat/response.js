import { reject } from './wire.js'

const check = ok => { if (!ok) reject('INVALID_RESPONSE') }
const isCount = n => Number.isSafeInteger(n) && n >= 0
function usage(value, ibm) {
  if (value == null) return
  const inputTokens = ibm ? value.prompt_tokens : value.promptTokens
  const outputTokens = ibm ? value.completion_tokens : value.completionTokens
  if (!isCount(inputTokens) || !isCount(outputTokens)) return
  return { inputTokens, outputTokens }
}

function ibmMessage(m) {
  if (!m) return ''
  check(typeof m === 'object' && (m.role == null || m.role === 'assistant'))
  check(m.tool_calls == null && !m.refusal)
  check(m.content == null || typeof m.content === 'string')
  return m.content ?? ''
}

function ociMessage(m) {
  if (!m) return ''
  check((m.role == null || m.role === 'ASSISTANT') && m.toolCalls == null)
  check(Array.isArray(m.content) && m.content.length <= 128)
  return m.content.map(block => {
    check(block?.type === 'TEXT' && typeof block.text === 'string')
    return block.text
  }).join('')
}

function one(choices) {
  check(Array.isArray(choices) && choices.length === 1 && choices[0] != null)
  return choices[0]
}

// The transport supplies decoded JSON (one frame for each SDK stream item).
// A provider terminal marker, not merely EOF, is required. No tools/reasoning.
export function decoder(route) {
  const ibm = route.service === 'watsonx'
  let finish, cost, closingEcho, bytes = 0, frames = 0
  function push(frame) {
    check(++frames <= 32768 && frame && typeof frame === 'object' && !frame.error && !frame.errors)
    const data = ibm || route.stream ? frame : frame.chatResponse
    check(data && (ibm || data.apiFormat == null || data.apiFormat === 'GENERIC'))
    if (route.kind === 'model') {
      const model = ibm ? frame.model_id : frame.modelId
      if (model != null) check(model === route.target)
    }
    const reported = usage(data.usage,ibm)
    if (reported) cost = reported
    if (ibm && route.stream && Array.isArray(data.choices) && data.choices.length === 0 && reported) return ''
    check(!finish)
    const choice = !ibm && route.stream ? data : one(data.choices)
    check(choice.index == null || choice.index === 0)
    const reason = ibm ? choice.finish_reason : choice.finishReason
    if (reason === 'time_limit') reject('TIMEOUT')
    if (reason === 'cancelled') reject('ABORTED')
    if (reason != null) {
      check(reason === 'stop' || reason === 'length')
      finish = reason === 'length' ? 'max-tokens' : 'stop'
    }
    // OCI GENERIC's closing stream item can repeat the final answer.
    const text = ibm ? ibmMessage(route.stream ? choice.delta : choice.message) : ociMessage(choice.message)
    if (!ibm && route.stream && finish) {
      closingEcho = text
      return ''
    }
    bytes += Buffer.byteLength(text)
    check(bytes <= 512 * 1024)
    return text
  }
  return { push, done(assembled) {
    check(finish && bytes && (!closingEcho || closingEcho === assembled))
    return { reason:{kind:finish}, usage:cost }
  } }
}
