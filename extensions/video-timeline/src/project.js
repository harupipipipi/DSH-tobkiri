// A single local source, ordered half-open ranges in source milliseconds.
// Never persist a filename, URL, file handle, media bytes or chat identity.
export const maxClips = 100
export const maxDurationMs = 15 * 60 * 1000
export const maxCaption = 240
const format = 'tobkiri-video-timeline'

export function newProject(media) {
  return { format, version: 1, media, clips: [{ inMs: 0, outMs: media.durationMs, caption: '' }] }
}

function shape(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k))
}

export function openProject(text) {
  const value = JSON.parse(text)
  if (!shape(value, ['format', 'version', 'media', 'clips']) || value.format !== format || value.version !== 1)
    throw Error('Unknown project format')
  const { media, clips } = value
  if (!shape(media, ['sha256', 'durationMs']) || typeof media.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(media.sha256)
    || !Number.isSafeInteger(media.durationMs) || media.durationMs < 1 || media.durationMs > maxDurationMs)
    throw Error('Invalid media reference')
  if (!Array.isArray(clips) || clips.length < 1 || clips.length > maxClips) throw Error('Invalid clip count')
  for (const c of clips) {
    if (!shape(c, ['inMs', 'outMs', 'caption']) || !Number.isSafeInteger(c.inMs) || !Number.isSafeInteger(c.outMs)
      || c.inMs < 0 || c.outMs > media.durationMs || c.outMs <= c.inMs
      || typeof c.caption !== 'string' || c.caption.length > maxCaption || /[\x00-\x1f\x7f]/.test(c.caption))
      throw Error('Invalid clip')
  }
  return value
}

export function matches(project, media) {
  return project.media.sha256 === media.sha256 && project.media.durationMs === media.durationMs
}

export function sequence(project) {
  let end = 0
  return project.clips.map((clip, index) => {
    const start = end
    end += clip.outMs - clip.inMs
    return { ...clip, index, start, end }
  })
}

export function edit(project, index, action, value) {
  const clips = project.clips.slice()
  const c = clips[index]
  if (!Number.isInteger(index) || !c) throw Error('Unknown clip')
  if (action === 'caption') {
    if (typeof value !== 'string' || value.length > maxCaption || /[\x00-\x1f\x7f]/.test(value)) throw Error('Invalid caption')
    clips[index] = { ...c, caption: value }
  } else if (action === 'left' || action === 'right') {
    const target = index + (action === 'left' ? -1 : 1)
    if (!clips[target]) throw Error('Invalid move')
    clips[target] = c
    clips[index] = project.clips[target]
  } else {
    if (!Number.isSafeInteger(value) || value <= c.inMs || value >= c.outMs) throw Error('Cut must be inside the clip')
    const head = { ...c, outMs: value }
    const tail = { ...c, inMs: value }
    if (action === 'split' && clips.length < maxClips) clips.splice(index, 1, head, tail)
    else if (action === 'trim-start') clips[index] = tail
    else if (action === 'trim-end') clips[index] = head
    else throw Error('Unsupported edit or clip limit reached')
  }
  return { ...project, clips }
}

export function stamp(ms) {
  const two = n => String(n).padStart(2, '0')
  return two(Math.floor(ms / 3600000)) + ':' + two(Math.floor(ms / 60000) % 60) + ':'
    + two(Math.floor(ms / 1000) % 60) + '.' + String(ms % 1000).padStart(3, '0')
}

export function webVtt(project) {
  // Blank clips retain their timeline duration but emit no cue.
  return 'WEBVTT\n\n' + sequence(project).filter(c => c.caption.trim()).map(c => {
    const text = c.caption.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    return stamp(c.start) + ' --> ' + stamp(c.end) + '\n' + text + '\n\n'
  }).join('')
}
