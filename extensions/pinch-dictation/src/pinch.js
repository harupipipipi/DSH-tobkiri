// The user wears two coloured dots (pink, green). This measures the dots,
// not hands, identities or skin colour. No learned model or network input.
export const width = 160, height = 120
const pile = () => ({ sx: 0, sy: 0, n: 0, left: width, right: 0, top: height, bottom: 0 })
function dot(p) {
  const w = p.right + 1 - p.left, h = p.bottom + 1 - p.top
  if (p.left < 3 || p.top < 3 || p.right >= width - 3 || p.bottom >= height - 3
    || p.n < 35 || p.n > 420 || w > 26 || h > 26 || w < .58 * h || h < .58 * w || p.n < w * h * .48) return
  return { x: p.sx / p.n, y: p.sy / p.n, r: Math.sqrt(p.n / Math.PI) }
}
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)

export function markers(pixels) {
  if (pixels.length !== width * height * 4) return
  const pink = pile(), green = pile()
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2]
    const p = r >= 125 && b >= 95 && r - g > 65 && b - g > 48 && r - b < 116 ? pink
      : g >= 125 && g - r > 55 && g - b > 42 ? green : null
    if (!p || pixels[i + 3] < 240) continue
    const x = (i / 4) % width, y = Math.floor(i / (4 * width))
    p.n++
    p.sx += x; p.sy += y
    p.left = Math.min(p.left, x); p.right = Math.max(p.right, x)
    p.top = Math.min(p.top, y); p.bottom = Math.max(p.bottom, y)
  }
  const a = dot(pink), b = dot(green)
  if (!a || !b || Math.max(a.r, b.r) > 1.45 * Math.min(a.r, b.r)) return
  const size = a.r + b.r, gap = distance(a, b) / size
  if (gap >= .85 && gap <= 9) return { a, b, size, gap }
}

// Feed only fresh camera frames. Require a stable open pose, a measured
// approach, then sustained contact. Lost evidence never counts as release.
export function onePinch() {
  let phase = 'align', since, last, scale, approached = false, frames = 0
  const end = value => { phase = 'spent'; return value }
  function held(yes, now, ms) {
    if (!yes) { since = undefined; frames = 0; return false }
    since ??= now
    return ++frames >= 3 && now - since >= ms
  }
  return (pair, now) => {
    if (phase === 'spent') return 'spent'
    if (!Number.isFinite(now)) return end('discard')
    if (last) {
      const dt = now - last.now
      if (!pair || dt <= 0 || dt > 400 || Math.abs(pair.size / scale - 1) > .32
        || Math.max(distance(pair.a, last.a), distance(pair.b, last.b)) > Math.min(38, 6 + dt * .42)) return end('discard')
    }
    if (phase === 'align') {
      if (!held(pair?.gap >= 3.1, now, 350)) return 'align'
      scale = pair.size
      phase = 'armed'
      since = undefined; frames = 0
    } else if (phase === 'armed') {
      if (pair.gap > 1.85 && pair.gap < 3) approached = true
      if (held(approached && pair.gap <= 1.7, now, 220)) {
        phase = 'holding'
        since = undefined; frames = 0
        last = { ...pair, now }
        return 'start'
      }
    } else if (held(pair.gap >= 2.6, now, 120)) {
      return end('stop')
    }
    last = { ...pair, now }
    return phase
  }
}

export const providerId = 'sensevoice-local'
export function selection(catalog, waking = false) {
  const choice = catalog?.selection
  if (choice?.mode !== 'explicit' || choice.providerId !== providerId
    || !['auto', 'zh', 'en', 'yue', 'ja', 'ko'].includes(choice.language) || !Array.isArray(catalog.providers)) return
  const choices = catalog.providers.filter(p => p.id === providerId)
  const provider = choices[0]
  if (choices.length !== 1 || provider.location !== 'host-local'
    || !['SenseVoiceSmall (INT8)', 'SenseVoiceSmall (FP32)'].includes(provider.name)
    || !Array.isArray(provider.languages) || !provider.languages.includes(choice.language)
    || !['ready', 'standby', ...(waking ? ['waking'] : [])].includes(provider.preparation?.phase)) return
  // A missing preparation object otherwise appears as "ready" in DSH's
  // generic snapshot. Require SenseVoice's completed cache and verification.
  const { steps } = provider.preparation
  if (!Array.isArray(steps) || !['check', 'verify'].every(k => steps.some(s => s.kind === k && s.status === 'complete'))
    || steps.some(s => s.kind !== 'load' && s.status !== 'complete')) return
  const { maxAudioBytes, maxDurationSeconds } = catalog
  if (!Number.isSafeInteger(maxAudioBytes) || !Number.isFinite(maxDurationSeconds)) return
  const seconds = Math.floor(Math.min(10, maxDurationSeconds, (maxAudioBytes - 44) / 32000))
  if (seconds >= 1) return { language: choice.language, seconds }
}
