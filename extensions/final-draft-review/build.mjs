import { build } from 'esbuild-wasm'
import { readFileSync } from 'node:fs'

const { name } = JSON.parse(readFileSync('package.json', 'utf8'))
// Use DSH's own React instance and its web module registration contract.
await build({
  entryPoints: ['src/client.jsx'], outfile: 'lib/client.js',
  bundle: true, format: 'cjs', target: 'es2022', external: ['react'],
  banner: { js: 'window.__ModuleLoader__.load({ id: ' + JSON.stringify(name) + ', factory(require) { const module = { exports: {} };' },
  footer: { js: 'return module.exports; } });' },
})
