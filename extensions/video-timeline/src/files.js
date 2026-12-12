import { maxDurationMs, openProject } from './project.js'

export async function readProject(file) {
  if (file.size > 256 * 1024) throw Error('Oversized JSON')
  return openProject(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()))
}

async function probe(url, signal) {
  const video = document.createElement('video')
  let timer, fail
  try {
    return await new Promise((resolve, reject) => {
      fail = () => reject(Error('Unsupported video'))
      timer = setTimeout(fail, 12000)
      const ready = () => {
        if (Number.isFinite(video.duration) && video.duration > 0 && video.videoWidth)
          resolve(Math.round(video.duration * 1000))
      }
      video.onerror = fail
      video.ondurationchange = video.onseeked = ready
      video.onloadedmetadata = () => {
        // Some locally recorded WebM files reveal their duration only on seek.
        if (video.duration === Infinity) video.currentTime = maxDurationMs / 1000 + 1
        ready()
      }
      signal.addEventListener('abort', fail, { once: true })
      video.preload = 'metadata'
      video.src = url
    })
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', fail)
    video.onerror = video.onloadedmetadata = video.ondurationchange = video.onseeked = null
    video.removeAttribute('src')
    video.load()
  }
}

export async function inspect(file, signal) {
  if (file.size < 12 || file.size > 64 * 1024 * 1024 || !crypto.subtle) throw Error('Unsupported file')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const webm = [0x1a, 0x45, 0xdf, 0xa3].every((v, i) => bytes[i] === v)
  const mp4 = String.fromCharCode(...bytes.slice(4, 8)) === 'ftyp'
  if (!webm && !mp4) throw Error('Unsupported container')
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  signal.throwIfAborted()
  const local = new Blob([bytes], { type: webm ? 'video/webm' : 'video/mp4' })
  const url = URL.createObjectURL(local)
  try {
    const durationMs = await probe(url, signal)
    if (durationMs <= 0 || durationMs > maxDurationMs) throw Error('Invalid duration')
    const sha256 = [...new Uint8Array(hash)].map(n => n.toString(16).padStart(2, '0')).join('')
    return { media: { sha256, durationMs }, local }
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function download(name, text, mime) {
  const url = URL.createObjectURL(new Blob([text], { type: mime + ';charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
