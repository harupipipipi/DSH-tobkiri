// Installed only in the disposable test context. No OS capture, permissions,
// enumeration, picker or pre-existing files. Use real tracks from our own
// synthetic canvas/oscillator and a fresh origin-private directory instead.
export function synthetic() {
  const media = navigator.mediaDevices
  if (!media) return
  const tracks = []
  const requests = []
  const mic = { label: '合成トーン', kind: 'audioinput', deviceId: 'tone' }
  const permission = Object.assign(new EventTarget(), { state: 'granted' })
  const s = { mode: '', starts: 0, stops: 0, writes: 0, surface: 'window' }
  const start = MediaRecorder.prototype.start, stop = MediaRecorder.prototype.stop
  MediaRecorder.prototype.start = function (...args) { s.starts++; return start.apply(this, args) }
  MediaRecorder.prototype.stop = function (...args) { s.stops++; return stop.apply(this, args) }

  async function root() {
    return (await navigator.storage.getDirectory()).getDirectoryHandle('合成テスト専用', { create: true })
  }
  async function files() {
    const names = []
    for await (const [name, folder] of (await root()).entries()) {
      for await (const [file, handle] of folder.entries()) {
        names.push({ name, file, size: (await handle.getFile()).size })
      }
    }
    return names
  }
  window.showDirectoryPicker = async ({ mode }) => {
    requests.push('directory')
    if (mode !== 'readwrite' || s.mode === 'folder-denied') throw new DOMException('', 'AbortError')
    const selected = await root()
    selected.queryPermission = async () => s.mode === 'folder-revoked' ? 'denied' : 'granted'
    return selected
  }
  const create = FileSystemFileHandle.prototype.createWritable
  FileSystemFileHandle.prototype.createWritable = async function (...args) {
    s.writes++
    const writer = await create.apply(this, args)
    if (s.mode === 'quota') writer.write = async () => { throw new DOMException('', 'QuotaExceededError') }
    if (s.mode === 'lost') {
      const close = writer.close.bind(writer)
      writer.close = async () => { await close(); throw Error('No receipt') }
    }
    return writer
  }
  function hold(track, title, settings, done) {
    Object.defineProperty(track, 'label', { value: title })
    const original = track.getSettings.bind(track)
    track.getSettings = () => ({ ...original(), ...settings() })
    const stop = track.stop.bind(track)
    track.stop = () => { if (track.readyState !== 'ended') done(); stop() }
    tracks.push(track)
    return track
  }
  function video() {
    const canvas = document.createElement('canvas')
    canvas.width = 640; canvas.height = 360
    const c = canvas.getContext('2d')
    let tick = 0
    function frame() {
      c.fillStyle = '#132439'; c.fillRect(0, 0, 640, 360)
      c.font = 'bold 20px sans-serif'; c.fillStyle = '#92cbdd'; c.fillText('LOCAL   /   SYNTHETIC WINDOW', 36, 60)
      c.font = 'bold 48px monospace'; c.fillStyle = 'white'; c.fillText('FRAME ' + String(++tick).padStart(4, '0'), 36, 138)
      for (let i = 0; i < 30; i++) {
        const h = 24 + 83 * (1 + Math.sin(i / 4 + tick / 11)) / 2
        c.fillStyle = i % 5 === 0 ? '#ffb573' : '#54d3b5'
        c.fillRect(36 + 19 * i, 311 - h, 12, h)
      }
    }
    frame()
    const timer = setInterval(frame, 40)
    const track = canvas.captureStream(25).getVideoTracks()[0]
    return hold(track, '合成映像 · パターン 01', () => ({ displaySurface: s.surface }), () => clearInterval(timer))
  }
  function audio() {
    const ctx = new AudioContext()
    const node = ctx.createOscillator()
    node.frequency.value = 440
    const destination = ctx.createMediaStreamDestination()
    if (s.mode !== 'silent') node.connect(destination)
    node.start()
    return hold(destination.stream.getAudioTracks()[0], mic.label,
      () => ({ deviceId: s.mode === 'wrong' ? 'other' : mic.deviceId }),
      () => { node.stop(); void ctx.close() })
  }
  async function after(kind, stream) {
    if (s.mode === 'late-' + kind) await new Promise(resolve => { s.grant = resolve })
    return stream
  }
  media.getDisplayMedia = async options => {
    requests.push('display')
    if (s.mode === 'display-denied') throw new DOMException('', 'NotAllowedError')
    if (options.audio !== false || options.surfaceSwitching !== 'exclude' || options.video.displaySurface !== 'window') throw Error('Unexpected options')
    return after('display', new MediaStream(s.mode === 'display-audio' ? [video(), audio()] : [video()]))
  }
  media.getUserMedia = async ({ audio: input, video }) => {
    const kind = input === true ? 'grant' : 'exact'
    requests.push(kind)
    if (video !== false || (kind === 'exact' && input.deviceId.exact !== mic.deviceId)) throw Error('Unexpected input')
    if (s.mode === 'mic-denied') throw new DOMException('', 'NotAllowedError')
    return after(kind, new MediaStream([audio()]))
  }
  navigator.permissions.query = async ({ name }) => name === 'microphone' ? permission : { state: 'denied' }
  media.enumerateDevices = async () => [{ ...mic, deviceId: 'default' }, mic]
  window.fixture = {
    state: s, files,
    report: () => ({ requests, starts: s.starts, stops: s.stops, writes: s.writes,
      live: tracks.filter(t => t.readyState === 'live').map(t => t.kind), late: !!s.grant }),
    reset: mode => { s.mode = mode; s.surface = 'window'; permission.state = 'granted' },
    release: () => { s.grant(); delete s.grant },
    revoke: () => { permission.state = 'denied'; permission.dispatchEvent(new Event('change')) },
    unplug: () => media.dispatchEvent(new Event('devicechange')),
    end: kind => {
      const track = tracks.find(t => t.readyState === 'live' && t.kind === kind)
      track.stop()
      track.dispatchEvent(new Event('ended'))
    },
    bytes: async name => {
      const folder = await (await root()).getDirectoryHandle(name)
      const file = await (await folder.getFileHandle('recording.webm')).getFile()
      const bytes = new Uint8Array(await file.arrayBuffer())
      return btoa(Array.from(bytes, v => String.fromCharCode(v)).join(''))
    },
  }
}
