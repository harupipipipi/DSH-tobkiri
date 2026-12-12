import { Recording } from 'dsh:audio'
import { width, height, markers, onePinch, selection } from './pinch.js'

const now = () => performance.now()
const halt = stream => stream?.getTracks().forEach(track => track.stop())
const denied = '権限・接続・機器、または端末内の音声設定を確認できないため破棄しました。'
const expired = '時間切れです。録音や保留中の内容を破棄しました。'

export function local(remote) {
  return window.isSecureContext && window.top === window
    && ['127.0.0.1', '[::1]'].includes(location.hostname)
    && globalThis.__DSH_REMOTE_ACCESS__?.owner === true
    && remote.$host?.isLoopback === true
}

// One instance belongs to exactly one visible dialog, editor revision and
// provider registration. It has no re-arm or retry transition.
export class Run {
  constructor(remote, actions, emit) {
    this.remote = remote
    this.actions = actions
    this.emit = emit
    this.abort = new AbortController()
    this.signal = this.abort.signal
    this.key = crypto.randomUUID()
    this.gesture = onePinch()
    this.permissions = []
    this.phase = 'consent'
    this.span = actions.captureInsertion()
    const options = { signal: this.signal }
    const lost = () => this.fail(denied)
    window.addEventListener('blur', lost, options)
    window.addEventListener('pagehide', lost, options)
    document.addEventListener('visibilitychange', () => { if (document.hidden) lost() }, options)
    navigator.mediaDevices?.addEventListener('devicechange', lost, options)
    this.limit(45000)
  }
  publish(phase, extra = {}) {
    if (this.signal.aborted) return
    this.phase = phase
    this.emit({ phase, policy: this.policy, ...extra })
  }
  limit(ms) {
    clearTimeout(this.timer)
    this.due = Math.min(now() + ms, this.authorizationEnds ?? Infinity)
    this.timer = setTimeout(() => this.fail(expired), Math.max(0, this.due - now()))
  }
  guard() {
    if (now() >= this.due) this.fail(expired)
    this.signal.throwIfAborted()
    if (!local(this.remote) || document.hidden || !document.hasFocus()
      || this.permissions.some(p => p.state !== 'granted')) throw Error()
  }
  fail(message = denied) {
    if (this.signal.aborted) return
    this.dispose()
    this.emit({ phase: 'error', message })
  }
  stopCamera() {
    clearInterval(this.watchdog)
    const video = this.video
    if (video) {
      if (this.frame !== undefined) video.cancelVideoFrameCallback(this.frame)
      video.pause()
      video.srcObject = null
    }
    this.video = undefined
    halt(this.camera)
    this.camera = undefined
  }
  dispose() {
    if (this.signal.aborted) return
    this.abort.abort()
    this.ticket = undefined
    if (this.issued && local(this.remote)) void this.post('drop', undefined, AbortSignal.timeout(1500)).catch(() => {})
    clearTimeout(this.timer)
    this.stopCamera()
    void this.recording?.dispose().catch(() => {})
    this.recording = undefined
    this.audio?.fill(0)
    this.audio = undefined
    this.text = undefined
    void this.watcher?.dispose().catch(() => {})
  }
  async post(op, body, signal = this.signal) {
    const headers = { 'x-pinch-recording': this.key }
    if (op === 'transcribe') {
      if (!this.ticket || !body) throw Error()
      headers['content-type'] = 'audio/wav'
      headers['x-pinch-ticket'] = this.ticket
      this.ticket = undefined
    }
    const url = new URL('/tobkiri-pinch-dictation/v1/' + op, location.origin)
    const response = await fetch(url, { method: 'POST', mode: 'same-origin', credentials: 'same-origin',
      redirect: 'error', cache: 'no-store', headers, body, signal })
    if (!response.ok) throw Error()
    return response.json()
  }
  async check() {
    this.guard()
    if (!this.issued) {
      this.issued = true
      this.authorizationEnds = now() + 74000
      const { ticket, language, seconds } = await this.post('arm')
      this.guard()
      if (typeof ticket !== 'string' || ticket.length !== 36 || !Number.isInteger(seconds) || seconds < 1 || seconds > 10) throw Error()
      this.ticket = ticket
      this.policy = { language, seconds }
    } else if (!this.same(await this.post('check'))) throw Error()
    this.guard()
    const result = await this.remote.speech.catalog()
    this.guard()
    if (!result?.ok || !this.same(selection(result.value))) throw Error()
  }
  same(policy) {
    return policy && this.policy?.language === policy.language && this.policy.seconds === policy.seconds
  }
  async watch() {
    try {
      this.watcher = this.remote.$stream({
        name: 'Pinch input availability', open: signal => this.remote.speech.follow(signal),
        ended: () => Error('Speech unavailable'), carrierFailed: () => this.fail(),
      })
      for await (const item of this.watcher) {
        if (this.signal.aborted) return
        if (!this.same(selection(item.value, this.phase === 'recognizing'))) throw Error()
        item.accept()
      }
    } catch { /* An unsupported or disconnected carrier must fail closed. */ }
    this.fail()
  }
  async permitted(name) {
    const permission = await navigator.permissions.query({ name })
    this.guard()
    if (permission.state !== 'granted') throw Error()
    permission.addEventListener('change', () => this.fail(), { signal: this.signal })
    this.permissions.push(permission)
  }
  async microphone() {
    if (this.phase !== 'consent') return
    this.publish('microphone')
    let preview
    try {
      if (!navigator.mediaDevices?.getUserMedia || !navigator.permissions?.query
        || !window.MediaRecorder || !window.OfflineAudioContext || !window.AudioContext
        || !HTMLVideoElement.prototype.requestVideoFrameCallback || !Promise.withResolvers) throw Error()
      if (!Number.isSafeInteger(this.span?.draftRev) || !Number.isSafeInteger(this.span?.start)
        || this.span.start < 0 || this.span.start !== this.span.end) return this.fail('選択範囲を解除し、入力位置を選び直してください。')
      await this.check()
      this.guard()
      void this.watch()
      this.guard()
      // Separate OS prompt. Discard the permission stream before arming;
      // DSH Recording will reacquire only this device after a stable pinch.
      if ((await navigator.permissions.query({ name: 'microphone' })).state === 'denied') throw Error()
      this.guard()
      preview = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      this.guard()
      const [track] = preview.getAudioTracks()
      if (preview.getTracks().length !== 1 || track.readyState !== 'live') throw Error()
      this.device = track.getSettings().deviceId
      if (!this.device) throw Error()
      halt(preview)
      preview = undefined
      await this.permitted('microphone')
      this.guard()
      this.publish('ready')
    } catch { this.fail() } finally { halt(preview) }
  }
  async cameraOn() {
    if (this.phase !== 'ready') return
    this.publish('camera')
    let stream
    try {
      await this.check()
      this.guard()
      if ((await navigator.permissions.query({ name: 'camera' })).state === 'denied') throw Error()
      this.guard()
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 20, max: 30 } },
      })
      this.guard()
      const [track] = stream.getVideoTracks()
      if (stream.getTracks().length !== 1 || track.readyState !== 'live') throw Error()
      this.camera = stream
      stream = undefined
      this.limit(20000)
      const lost = () => { if (this.camera) this.fail() }
      for (const event of ['ended', 'mute']) track.addEventListener(event, lost, { signal: this.signal })
      await this.permitted('camera')
      this.guard()
      const video = this.video = document.createElement('video')
      video.muted = true
      video.playsInline = true
      video.srcObject = this.camera
      const canvas = document.createElement('canvas')
      canvas.width = width; canvas.height = height
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) throw Error()
      await video.play()
      this.guard()
      this.publish('align')
      let last = now()
      this.watchdog = setInterval(() => {
        if (now() - last > 600 || track.readyState !== 'live' || track.muted) this.fail()
      }, 100)
      const frame = () => {
        if (this.signal.aborted || this.video !== video) return
        try {
          this.guard()
          if (track.muted || track.readyState !== 'live' || now() - last > 600) throw Error()
          last = now()
          const scale = Math.min(video.videoWidth / width, video.videoHeight / height)
          context.drawImage(video, (video.videoWidth - width * scale) / 2, (video.videoHeight - height * scale) / 2,
            width * scale, height * scale, 0, 0, width, height)
          const pixels = context.getImageData(0, 0, width, height).data
          context.clearRect(0, 0, width, height)
          let pair
          try { pair = markers(pixels) } finally { pixels.fill(0) }
          const action = this.gesture(pair, last)
          if (action === 'discard') return this.fail('目印を見失ったため破棄しました。')
          if (action === 'stop') { void this.finish(); return }
          if (action === 'start') void this.begin()
          if (!this.camera) return
          this.publish(action === 'armed' ? 'armed' : this.phase, {
            pair, left: Math.ceil((this.due - last) / 1000),
          })
          this.frame = video.requestVideoFrameCallback(frame)
        } catch { this.fail() }
      }
      this.frame = video.requestVideoFrameCallback(frame)
    } catch { this.fail() } finally { halt(stream) }
  }
  async begin() {
    if (this.phase !== 'armed') return this.fail()
    this.publish('starting')
    try {
      this.guard()
      this.limit(Math.min(this.policy.seconds * 1000, this.due - now()))
      this.recording = new Recording(() => {}, this.device)
      await this.recording.start(() => this.fail())
      this.guard()
      this.publish('recording')
    } catch { this.fail() }
  }
  async finish() {
    if (this.phase !== 'recording') return this.fail()
    this.publish('stopping')
    this.stopCamera()
    let wav
    try {
      this.guard()
      this.limit(4000)
      wav = await this.recording.stop(this.policy.seconds)
      this.guard()
      this.recording = undefined
      if (wav.length < 8044 || wav.length > this.policy.seconds * 32000 + 44) throw Error()
      this.audio = wav
      wav = undefined
      this.limit(20000)
      this.publish('recorded', { duration: ((this.audio.length - 44) / 32000).toFixed(1) })
    } catch { this.fail() } finally { wav?.fill(0) }
  }
  async recognize() {
    if (this.phase !== 'recorded') return
    this.publish('recognizing')
    try {
      await this.check()
      this.guard()
      this.limit(30000)
      // Fetch takes a copy of this BufferSource. Only this explicit action
      // can attach the one-use ticket and WAV to the local request.
      const transfer = this.post('transcribe', this.audio)
      this.audio.fill(0)
      this.audio = undefined
      const result = await transfer
      this.guard()
      await this.check()
      this.guard()
      const text = result?.text
      if (typeof text !== 'string' || !text.trim() || text.length > 4000) throw Error()
      this.text = text
      this.limit(30000)
      this.publish('result', { text })
    } catch { this.fail() }
  }
  async insert() {
    if (this.phase !== 'result') return
    this.publish('inserting')
    try {
      await this.check()
      this.guard()
      if (!this.actions.insertText(this.text, this.span)) return this.fail('下書きが変わったため、挿入せず破棄しました。')
      this.dispose()
      this.emit({ phase: 'done' })
    } catch { this.fail() }
  }
}
