import { build, transform } from 'esbuild-wasm'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

// Build from DSH's published ./src/* export. Do not reimplement its recorder,
// encode a custom file, or depend on the built-in microphone button's DOM.
const prefix = process.env.DSH_RUNTIME
if (!prefix) throw Error('Set DSH_RUNTIME to an isolated DSH 0.3.0-rc.1 npm prefix')
const from = createRequire(resolve(prefix, 'node_modules/@deepseek-ai/dsh/package.json'))
const name = '@deepseek-ai/dsh-experimental-client-ui-voice-input'
if (from(name + '/package.json').version !== '0.3.0-rc.1') throw Error('Unexpected Voice Input version')
const source = readFileSync(from.resolve(name + '/src/client/audio.ts'))
if (createHash('sha256').update(source).digest('hex') !== '890d7cf703ad664fc9aeb763ff6cd8d9baafc90e9ebae08d354c3f9458bf1b27')
  throw Error('Unexpected DSH recorder source')
const license = '/*! DSH Voice Input audio.ts, MIT\n' + readFileSync('LICENSE-DSH', 'utf8') + '*/\n'
await build({
  entryPoints: ['src/client.jsx'], outfile: 'lib/client.js',
  bundle: true, format: 'cjs', target: 'es2022', external: ['react'],
  plugins: [{
    name: 'pinned-recorder',
    setup(api) {
      api.onResolve({ filter: /^dsh:audio$/ }, () => ({ path: 'audio.ts', namespace: 'pinned-recorder' }))
      api.onLoad({ filter: /.*/, namespace: 'pinned-recorder' }, () => ({ contents: source, loader: 'ts' }))
    },
  }],
  banner: { js: license + 'window.__ModuleLoader__.load({ id: "tobkiri-pinch-dictation", factory(require) { const module = { exports: {} };' },
  footer: { js: 'return module.exports; } });' },
})

// Use exactly the same canonical PCM validation as DSH's own SpeechController.
const speech = '@deepseek-ai/dsh-experimental-speech-to-text'
if (from(speech + '/package.json').version !== '0.3.0-rc.1') throw Error('Unexpected speech version')
const wave = readFileSync(from.resolve(speech + '/src/wave.ts'))
if (createHash('sha256').update(wave).digest('hex') !== '327ccada351389c7f56cc2c868cfec12bd7a065bc24b559bbe8f1ee99ab386a4')
  throw Error('Unexpected DSH WAV validation source')
const { code } = await transform(wave, { loader: 'ts', format: 'esm', target: 'es2022' })
writeFileSync('lib/wave.js', license.replace('Voice Input audio.ts', 'Speech to Text wave.ts') + code)
