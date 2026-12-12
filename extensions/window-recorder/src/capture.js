import { permitted, replay, store } from './artifact.js'

export const bytes = 16 * 1024 * 1024
export const limit = 30
export const formats = ['video/webm;codecs=vp8', 'video/webm;codecs=vp8,opus']
const captureOptions = {
  video: { displaySurface: 'window', frameRate: { ideal: 24, max: 30 }, width: { max: 1920 }, height: { max: 1080 } },
  audio: false, systemAudio: 'exclude', windowAudio: 'exclude', surfaceSwitching: 'exclude',
  selfBrowserSurface: 'exclude', monitorTypeSurfaces: 'exclude',
}
function ensure(ok) { if (!ok) throw Error('Unavailable') }
function stop(stream) { stream?.getTracks().forEach(track => track.stop()) }
function label(value) {
  return typeof value === 'string' && value.trim().length > 0
    && value.length <= 256 && !/[\p{Cc}\p{Cf}]/u.test(value)
}

export function physical(device) {
  return device.kind === 'audioinput' && !!device.deviceId
    && !['default', 'communications'].includes(device.deviceId) && label(device.label)
}
export function matches(stream, spec) {
  const [track, extra] = stream.getTracks()
  if (!track || extra || !label(track.label) || !track.id || track.readyState !== 'live'
    || !track.enabled || track.muted || track.kind !== spec.kind || (spec.track && track !== spec.track)
    || (spec.label && spec.label !== track.label)) return false
  const settings = track.getSettings()
  return spec.kind === 'video' ? settings.displaySurface === 'window'
    : spec.kind === 'audio' && !!spec.deviceId && settings.deviceId === spec.deviceId
}

// One instance per opened dialog. A terminal state never returns to a
// permission, recording or save operation. Late grants are stopped on arrival.
export class Take {
  constructor(authorized, render) {
    this.authorized = authorized
    this.render = render
    this.view = { phase: 'new' }
    this.life = new AbortController()
    this.media = new AbortController()
    this.streams = new Set()
    this.chunks = []
    this.total = 0
    this.deadline = Infinity
    this.nextPermissionCheck = 0
    this.watch = setInterval(() => {
      try {
        this.check()
        if (this.screen && this.directory && performance.now() >= this.nextPermissionCheck) {
          this.nextPermissionCheck = Infinity
          permitted(this.directory).catch(() => false).then(ok => {
            if (!ok && this.screen) this.interrupt()
            this.nextPermissionCheck = performance.now() + 1200
          })
        }
        if (this.view.phase === 'recording') {
          const elapsed = Math.floor((performance.now() - this.began) / 1000)
          if (elapsed !== this.view.elapsed) this.set('recording', { elapsed })
        }
      } catch { this.interrupt() }
    }, 160)
  }
  set(phase, fields = {}) {
    if (this.life.signal.aborted) return
    this.view = { ...this.view, phase, ...fields }
    this.render(this.view)
  }
  check() {
    this.life.signal.throwIfAborted()
    ensure(this.authorized() && performance.now() < this.deadline)
    for (const input of [this.screen, this.audio]) {
      if (input) ensure(matches(input.stream, input))
    }
    if (this.permission) ensure(this.permission.state === 'granted')
  }
  release() {
    this.media.abort()
    const recorder = this.recorder
    this.recorder = this.screen = this.audio = this.permission = null
    if (recorder) {
      recorder.ondataavailable = recorder.onstop = recorder.onerror = null
      if (recorder.state !== 'inactive') try { recorder.stop() } catch {}
    }
    for (const stream of this.streams) stop(stream)
    this.streams.clear()
  }
  finish(phase) {
    if (this.life.signal.aborted) return
    this.life.abort()
    clearInterval(this.watch)
    this.release()
    this.chunks = []
    this.data = this.directory = this.choices = null
    const { folder, name } = this.view
    this.view = ['uncertain', 'unknown', 'saved', 'failed', 'full'].includes(phase)
      ? { phase, folder, name } : { phase }
    this.render(this.view)
  }
  interrupt() {
    const { phase } = this.view
    if (['saved', 'failed', 'full', 'unknown'].includes(phase)) this.finish(phase)
    else this.finish(phase === 'saving' ? 'uncertain' : 'interrupted')
  }
  async action(from, busy, failed, run) {
    if (this.life.signal.aborted || this.view.phase !== from) return
    try {
      this.check()
      this.set(busy)
      await run()
    } catch { this.finish(failed) }
  }
  folder() {
    return this.action('new', 'picking', 'noFolder', async () => {
      const directory = await window.showDirectoryPicker({ mode: 'readwrite' })
      ensure(await permitted(directory) && label(directory.name))
      this.check()
      this.directory = directory
      const name = 'DSH-Capture-' + crypto.randomUUID()
      this.set('folder', { folder: directory.name, name })
    })
  }
  // Own returned streams before validating their shape, including unexpected
  // tracks. No silently stripped audio, reassignment or late grant.
  async own(request) {
    const stream = await request
    if (this.media.signal.aborted) { stop(stream); throw Error('Cancelled') }
    this.streams.add(stream)
    this.check()
    return stream
  }
  observe(stream, spec) {
    ensure(matches(stream, spec))
    const [track] = stream.getTracks()
    const fail = () => this.interrupt()
    for (const [target, events] of [[stream, ['addtrack', 'removetrack', 'inactive']], [track, ['ended', 'mute']]]) {
      for (const event of events) target.addEventListener(event, fail, { signal: this.media.signal })
    }
    return { ...spec, stream, track, label: track.label }
  }
  display() {
    return this.action('folder', 'choosing', 'noWindow', async () => {
      const video = await this.own(navigator.mediaDevices.getDisplayMedia(captureOptions))
      this.screen = this.observe(video, { kind: 'video' })
      this.deadline = performance.now() + 60000
      this.set('preview', { screen: video, title: this.screen.label })
    })
  }
  frame(stream) {
    if (this.screen?.stream === stream && !this.view.frame) this.set(this.view.phase, { frame: true })
  }
  microphones() {
    return this.action('preview', 'asking', 'noMic', async () => {
      ensure(!this.audio)
      const devices = navigator.mediaDevices
      // This temporary permission stream is never a recording source.
      const probe = await this.own(devices.getUserMedia({ audio: true, video: false }))
      ensure(probe.getAudioTracks().length === 1 && !probe.getVideoTracks().length)
      const [temporary] = probe.getAudioTracks()
      const lost = () => this.interrupt()
      temporary.addEventListener('ended', lost, { signal: this.media.signal })
      const choices = (await devices.enumerateDevices()).filter(physical)
      ensure(temporary.readyState === 'live')
      temporary.removeEventListener('ended', lost)
      stop(probe)
      this.streams.delete(probe)
      this.check()
      ensure(choices.length > 0 && new Set(choices.map(d => d.deviceId)).size === choices.length
        && new Set(choices.map(d => d.label)).size === choices.length)
      this.choices = choices
      this.set('select', { choices: choices.map(d => d.label) })
    })
  }
  microphone(index) {
    return this.action('select', 'acquiring', 'noMic', async () => {
      const device = this.choices[index]
      ensure(device && physical(device))
      const devices = navigator.mediaDevices
      const stream = await this.own(devices.getUserMedia({ audio: { deviceId: { exact: device.deviceId } }, video: false }))
      this.audio = this.observe(stream, { kind: 'audio', deviceId: device.deviceId, label: device.label })
      const permission = await navigator.permissions.query({ name: 'microphone' })
      this.check()
      ensure(permission.state === 'granted')
      this.permission = permission
      const stop = () => this.interrupt()
      permission.addEventListener('change', stop, { signal: this.media.signal })
      devices.addEventListener('devicechange', stop, { signal: this.media.signal })
      this.choices = null
      this.set('preview', { mic: device.label, choices: undefined })
    })
  }
  start() {
    return this.action('preview', 'starting', 'cannotStart', async () => {
      ensure(this.view.frame && this.screen && !!this.audio === !!this.view.mic)
      ensure(MediaRecorder.isTypeSupported(formats[Number(!!this.audio)]))
      ensure(await permitted(this.directory))
      this.check()
      const source = new MediaStream([this.screen.track, ...(this.audio ? [this.audio.track] : [])])
      const recorder = new MediaRecorder(source, {
        mimeType: formats[Number(!!this.audio)], videoBitsPerSecond: 2500000,
      })
      this.recorder = recorder
      recorder.onerror = () => this.interrupt()
      recorder.ondataavailable = event => {
        if (this.life.signal.aborted || !event.data.size) return
        this.total += event.data.size
        if (this.total > bytes) this.finish('limit')
        else this.chunks.push(event.data)
      }
      recorder.onstop = () => this.flush()
      recorder.start(500)
      this.began = performance.now()
      this.deadline = this.began + limit * 1000
      this.set('recording', { elapsed: 0 })
    })
  }
  stop() {
    return this.action('recording', 'stopping', 'interrupted', async () => {
      ensure(this.recorder?.state === 'recording')
      this.deadline = performance.now() + 5000
      this.recorder.stop()
      // Stop hardware immediately. Keep only the recorder's final callbacks.
      const recorder = this.recorder
      this.recorder = null
      this.release()
      this.recorder = recorder
      this.set('stopping', { screen: null })
    })
  }
  flush() {
    if (this.view.phase !== 'stopping') return this.interrupt()
    return this.action('stopping', 'verifying', 'unplayable', async () => {
      this.release()
      this.deadline = performance.now() + 9000
      const data = new Blob(this.chunks, { type: 'video/webm' })
      this.chunks = []
      ensure(data.size && data.size <= bytes)
      await replay(data, !!this.view.mic, this.life.signal)
      this.check()
      this.deadline = Infinity
      this.data = data
      this.set('review', { data })
    })
  }
  save() {
    return this.action('review', 'saving', 'uncertain', async () => {
      this.deadline = performance.now() + 60000
      const result = await store(this.directory, this.view.name, this.data, () => this.check(),
        file => replay(file, !!this.view.mic, this.life.signal))
      this.check()
      this.directory = this.data = null
      this.deadline = Infinity
      this.set(result.phase, { data: result.file ?? this.view.data })
    })
  }
}
