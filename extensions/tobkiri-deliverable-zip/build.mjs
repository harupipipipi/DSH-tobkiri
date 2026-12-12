import { build } from 'esbuild-wasm'
import { readFileSync } from 'node:fs'

const { name } = JSON.parse(readFileSync('package.json', 'utf8'))
const license = readFileSync('node_modules/fflate/LICENSE', 'utf8')
await build({
  entryPoints: ['src/client.jsx'], bundle: true, platform: 'browser', format: 'cjs',
  outfile: 'lib/client.js', target: 'es2022', external: ['react'], loader: { '.css': 'text' },
  banner: { js: '/* fflate\n' + license + '\n*/\nwindow.__ModuleLoader__.load({ id:' +
    JSON.stringify(name) + ', factory(require) { const module={exports:{}};' },
  footer: { js: ';return module.exports; } });' },
})
