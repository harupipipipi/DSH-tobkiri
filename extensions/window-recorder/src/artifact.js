// Browser-selected folder. The single, fresh artifact directory is the only
// destination. Never delete existing entries, even on failure.
export const filename = 'recording.webm'
const writable = { mode: 'readwrite' }
export async function permitted(directory) {
  return directory?.kind === 'directory' && !!directory.name
    && await directory.queryPermission(writable) === 'granted'
}

async function unused(parent, method, name) {
  try { await parent[method](name) }
  catch (error) {
    if (error?.name === 'NotFoundError') return
    throw error
  }
  throw Error('Occupied')
}

export async function store(directory, name, data, check, replay) {
  let stream, committing = false
  try {
    check()
    if (!/^DSH-Capture-[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(name)
      || !await permitted(directory)) throw Error('Unavailable')
    await unused(directory, 'getDirectoryHandle', name)
    check()
    const folder = await directory.getDirectoryHandle(name, { create: true })
    await unused(folder, 'getFileHandle', filename)
    check()
    const file = await folder.getFileHandle(filename, { create: true })
    check()
    stream = await file.createWritable({ mode: 'exclusive' })
    if ((await file.getFile()).size !== 0) throw Error('Occupied')
    check()
    await stream.write(data)
    check()
    committing = true
    await stream.close()
    // After close(), a failure means "unknown", not "not saved".
    check()
    const saved = await (await (await directory.getDirectoryHandle(name)).getFileHandle(filename)).getFile()
    if (saved.size !== data.size) throw Error('Changed')
    const a = new Uint8Array(await data.arrayBuffer())
    const b = new Uint8Array(await saved.arrayBuffer())
    if (a.some((byte, index) => byte !== b[index])) throw Error('Changed')
    check()
    await replay(saved)
    check()
    return { phase: 'saved', file: saved }
  } catch (error) {
    if (committing) return { phase: 'unknown' }
    if (stream) try { await stream.abort() } catch { return { phase: 'unknown' } }
    return { phase: error?.name === 'QuotaExceededError' ? 'full' : 'failed' }
  }
}

// Decode, don't infer success from a MIME string, file size or stop event.
// The player has no src other than this take's blob and no audio output.
export async function replay(data, mic, signal) {
  signal.throwIfAborted()
  const node = document.createElement('video')
  const url = URL.createObjectURL(data)
  node.disableRemotePlayback = true
  node.disablePictureInPicture = true
  node.muted = true
  node.playsInline = true
  const guard = AbortSignal.any([signal, AbortSignal.timeout(6000)])
  let output
  try {
    await new Promise((resolve, reject) => {
      guard.addEventListener('abort', reject, { once: true })
      node.onerror = reject
      node.requestVideoFrameCallback((_, frame) => {
        if (!(frame.width > 0 && frame.height > 0)) { reject(); return }
        node.requestVideoFrameCallback((_, next) => next.mediaTime > frame.mediaTime ? resolve() : reject())
      })
      node.src = url
      node.play().catch(reject)
    })
    guard.throwIfAborted()
    output = node.captureStream()
    if (output.getVideoTracks().length !== 1 || output.getAudioTracks().length !== Number(mic)) throw Error('Tracks')
    if (mic) {
      const offline = new OfflineAudioContext(1, 1, 16000)
      const samples = await offline.decodeAudioData(await data.arrayBuffer())
      guard.throwIfAborted()
      let present = false
      for (let channel = 0; channel < samples.numberOfChannels; channel++) {
        if (samples.getChannelData(channel).some(value => Math.abs(value) > 0.0005)) present = true
      }
      if (!present) throw Error('No audio')
    }
  } finally {
    output?.getTracks().forEach(track => track.stop())
    node.pause()
    node.onerror = null
    node.removeAttribute('src')
    node.load()
    URL.revokeObjectURL(url)
  }
}
