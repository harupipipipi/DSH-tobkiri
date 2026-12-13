// The child is a fixed, one-window fixture. Never start a general desktop helper.
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const operations = ['frame', 'click', 'frame', 'text', 'frame']
const letters = ['.###..#...#', '#...#.#..#.', '#...#.#.#..', '#...#.##...', '#...#.#.#..', '#...#.#..#.', '.###..#...#']
function requireThat(value, reason = 'invalid-fixture-reply') {
  if (!value) throw Error(reason)
}

export function matchesImage(frame, expected) {
  if (!['empty', 'focus', 'OK'].includes(expected)) return false
  const pixels = Buffer.from(frame.rgba, 'base64')
  if (pixels.length !== 32 * 16 * 4) return false
  for (let y = 0; y < 16; ++y) for (let x = 0; x < 32; ++x) {
    const outside = x < 2 || x > 29 || y < 2 || y > 13
    const border = x === 2 || x === 29 || y === 2 || y === 13
    const letter = expected === 'OK' && letters[y - 5]?.[x - 10] === '#'
    const shade = outside ? 8 : border ? (expected === 'empty' ? 65 : 127) : letter ? 255 : 0
    const offset = (y * 32 + x) * 4
    if (pixels[offset] !== shade || pixels[offset + 1] !== shade ||
      pixels[offset + 2] !== shade || pixels[offset + 3] !== 255) return false
  }
  return true
}

export function evidence(before, receipt, after, expected) {
  const delivered = !!before.owner && before.owner === receipt?.owner && before.revision === receipt.revision &&
    ((expected === 'focus' && receipt.queued === 'click') || (expected === 'OK' && receipt.queued === 'text'))
  const effectObserved = !!before.owner && before.owner === after.owner &&
    after.revision === before.revision + 1 && before.rgba !== after.rgba
  return { delivered, effectObserved, postconditionVerified: delivered && effectObserved && matchesImage(after, expected) }
}

export async function withDummy(selection, signal, examine) {
  requireThat(selection === 'sdl-dummy' && process.platform === 'linux' && process.arch === 'x64', 'unsupported-fixture')
  signal.throwIfAborted()
  const child = spawn('/usr/bin/python3', ['-I', '-S', '-B', '-u', fileURLToPath(new URL('dummy.py', import.meta.url)), '--sdl-dummy-only'], {
    env: { SDL_VIDEODRIVER: 'dummy', SDL_RENDER_DRIVER: 'software', SDL_AUDIODRIVER: 'dummy' },
    stdio: ['pipe', 'pipe', 'ignore'], shell: false,
  })
  const exited = new Promise(resolve => {
    child.once('error', () => resolve(false))
    child.once('close', (code, reason) => resolve(code === 0 && !reason))
  })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const bound = setTimeout(() => child.kill('SIGKILL'), 5000)
  let live = true, busy = false, current = null, step = 0
  const stop = () => {
    if (!live) return
    live = false
    current = null
    child.stdin.end('stop\n')
  }
  child.stdin.on('error', stop)
  signal.addEventListener('abort', stop, { once: true })
  async function receive() {
    const { value, done } = await lines.next()
    requireThat(!done && value.length < 4096)
    return JSON.parse(value)
  }
  let result, released = false
  try {
    const hello = await receive()
    requireThat(hello.driver === 'dummy' && Number.isSafeInteger(hello.window) && hello.window > 0)
    const target = Object.freeze({ generation: randomUUID(), window: hello.window })
    async function request(owner, op, observed) {
      requireThat(live && !signal.aborted, 'closed')
      requireThat(owner === target, 'wrong-target')
      requireThat(!busy, 'busy')
      if (op !== 'frame') requireThat(current && observed === current, 'stale-observation')
      requireThat(step < operations.length && op === operations[step], 'unsupported-action')
      busy = true
      current = null
      try {
        child.stdin.write(op + '\n')
        const reply = await receive()
        ++step
        signal.throwIfAborted()
        requireThat(live && reply.window === target.window)
        if (op !== 'frame') {
          requireThat(reply.queued === op)
          return Object.freeze({ queued: op, owner, revision: observed.revision })
        }
        requireThat(typeof reply.frame === 'string' && Buffer.from(reply.frame, 'base64').length === 2048)
        current = Object.freeze({ owner, revision: (step + 1) / 2, rgba: reply.frame })
        return current
      } catch (error) {
        stop()
        throw error
      } finally { busy = false }
    }
    signal.throwIfAborted()
    result = await examine({ target, request })
    signal.throwIfAborted()
  } finally {
    stop()
    signal.removeEventListener('abort', stop)
    try { released = (await receive()).released === true }
    catch { released = false }
    const normal = await exited
    clearTimeout(bound)
    requireThat(normal && released, 'fixture-release-unconfirmed')
  }
  signal.throwIfAborted()
  return { result, fixtureReleased: released }
}

export async function verifyDummy(signal) {
  return withDummy('sdl-dummy', signal, async ({ target, request }) => {
    const first = await request(target, 'frame')
    requireThat(matchesImage(first, 'empty'), 'unexpected-first-image')
    const click = await request(target, 'click', first)
    const second = await request(target, 'frame')
    const focus = evidence(first, click, second, 'focus')
    const frames = [first, second]
    let text = null
    if (focus.postconditionVerified) {
      const input = await request(target, 'text', second)
      const last = await request(target, 'frame')
      frames.push(last)
      text = evidence(second, input, last, 'OK')
    }
    return { scope: 'process-local-sdl-dummy-only', focus, text,
      frameHashes: frames.map(f => createHash('sha256').update(Buffer.from(f.rgba, 'base64')).digest('hex')) }
  })
}
