// Inject only in a new browser context whose Chromium process also has
// --use-fake-device-for-media-stream. No native getUserMedia call is made.
export function fakeDevices() {
  const media = navigator.mediaDevices
  if (!media) return
  const requests = [], tracks = []
  const permissions = {
    camera: Object.assign(new EventTarget(), { state: 'granted' }),
    microphone: Object.assign(new EventTarget(), { state: 'granted' }),
  }
  const state = { gap: 52, wait: '', starts: 0, releases: 0, wipe: 0 }
  navigator.permissions.query = async ({ name }) => permissions[name] ?? { state: 'denied' }
  media.enumerateDevices = async () => []
  const start = MediaRecorder.prototype.start, stop = MediaRecorder.prototype.stop
  MediaRecorder.prototype.start = function (...args) { state.starts++; return start.apply(this, args) }
  MediaRecorder.prototype.stop = function (...args) { state.releases++; return stop.apply(this, args) }
  const fill = Uint8Array.prototype.fill
  Uint8Array.prototype.fill = function (value, ...args) {
    const wav = value === 0 && this.length > 44 && this[0] === 82 && this[1] === 73 && this[2] === 70 && this[3] === 70
    const result = fill.call(this, value, ...args)
    if (wav && !this.some(byte => byte !== 0)) state.wipe++
    return result
  }
  function audio() {
    const ctx = new AudioContext()
    const source = ctx.createOscillator()
    source.frequency.value = 330
    const destination = ctx.createMediaStreamDestination()
    source.connect(destination)
    source.start()
    return { stream: destination.stream, end: () => { source.stop(); void ctx.close() } }
  }
  function video() {
    const canvas = document.createElement('canvas')
    canvas.width = 160; canvas.height = 120
    const g = canvas.getContext('2d')
    let tick = 0
    const paint = () => {
      g.fillStyle = '#151515'; g.fillRect(0, 0, 160, 120)
      g.fillStyle = '#808080'; g.fillRect(++tick % 150, 1, 2, 1)
      if (state.gap < 0) return
      for (const [x, color] of [[80 - state.gap / 2, '#fd349d'], [80 + state.gap / 2, '#2ae872']]) {
        g.beginPath()
        g.arc(x, 60, 6, 0, 2 * Math.PI)
        g.fillStyle = color; g.fill()
      }
    }
    paint()
    const timer = setInterval(paint, 40)
    return { stream: canvas.captureStream(25), end: () => clearInterval(timer) }
  }
  media.getUserMedia = async args => {
    if (!!args.video === !!args.audio) throw Error('Request one device at a time')
    const name = args.video ? 'camera' : 'microphone'
    requests.push(name)
    if (permissions[name].state !== 'granted') throw new DOMException('Unavailable', 'NotAllowedError')
    const { stream, end } = args.video ? video() : audio()
    const [track] = stream.getTracks()
    tracks.push(track)
    const release = track.stop.bind(track)
    track.stop = () => { if (track.readyState === 'live') { release(); end() } }
    track.getSettings = () => ({ deviceId: name + '-fixture' })
    if (state.wait === name) await new Promise(resolve => { state.grant = resolve })
    return stream
  }
  window.mediaFixture = {
    state,
    lose(name) {
      const status = permissions[name]
      status.state = 'denied'
      status.dispatchEvent(new Event('change'))
    },
    grant() { permissions.camera.state = permissions.microphone.state = 'granted' },
    disconnect(kind) { tracks.findLast(t => t.kind === kind && t.readyState === 'live')?.dispatchEvent(new Event('ended')) },
    report() {
      return { requests, live: tracks.filter(t => t.readyState === 'live').map(t => t.kind),
        starts: state.starts, stops: state.releases, wipe: state.wipe }
    },
  }
}
