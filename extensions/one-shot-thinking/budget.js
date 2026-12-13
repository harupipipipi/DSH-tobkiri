// The host that owns a dedicated receiver supplies the contract; a user
// never supplies a property path, URL, credential, route, or normalized value.
export function readTokens(value, { min, max, step }) {
  const match = typeof value === 'string' && value.length <= 20 &&
    /^(0|[1-9][0-9]*)(?:\.([0-9]{1,3}))?(k)?$/u.exec(value)
  if (!match || (match[2] && !match[3])) {
    return { error: '半角整数か小文字の k を使ってください（例：1500、1.5k）。小数は k の前の3桁までです。' }
  }
  // Exact decimal SI, never binary or rounded fractional tokens.
  const tokens = match[3] ? BigInt(match[1]) * 1000n + BigInt((match[2] || '').padEnd(3, '0')) : BigInt(match[1])
  if (tokens < min || tokens > max) return { error: `${min}〜${max} トークンの範囲で指定してください。` }
  if ((tokens - BigInt(min)) % BigInt(step) !== 0n) return { error: `${min} から ${step} 刻みで指定してください。` }
  return { tokens: Number(tokens) }
}

export function contractOf(declaration) {
  const { provider, model, field, min, max, step, revision } = declaration
  const contract = { provider, model, field, min, max, step, revision }
  if (typeof provider !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(provider) ||
    Object.keys(declaration).some(key => !Object.hasOwn(contract, key)) ||
    typeof model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(model) ||
    model.includes('//') || field !== 'thinking_token_budget' ||
    (revision !== undefined && (typeof revision !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(revision))) ||
    ![min, max, step].every(n => Number.isSafeInteger(n) && n > 0) ||
    min > max || (max - min) % step !== 0) throw Error('Unsupported receiver contract')
  return Object.freeze(contract)
}

export const messages = text => [{ role: 'user', content: [{ type: 'text', text }] }]

// Check both the SDK's proposed payload and the serialized body handed to
// the transport. No headers, auth data or original body are logged or kept.
export function matchesPreview(job, body) {
  const cap = body?.max_tokens ?? body?.max_completion_tokens
  return cap === job.ceiling && (body.max_tokens === undefined || body.max_completion_tokens === undefined) &&
    body.thinking_token_budget === job.tokens && body.reasoning_effort === job.wireEffort &&
    body.model === job.model && body.stream === true && body.tools === undefined &&
    body.thinking === undefined && body.reasoning === undefined && body.chat_template_kwargs === undefined &&
    body.provider === undefined && body.providerOptions === undefined &&
    JSON.stringify(body.messages) === JSON.stringify(messages(job.text))
}
