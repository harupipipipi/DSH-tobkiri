import { build } from 'esbuild-wasm'
import { readFileSync, writeFileSync } from 'node:fs'

const { name } = JSON.parse(readFileSync('package.json', 'utf8'))
// DSH supplies React. Time evaluation must be bundled: it is not a browser
// baseline module, and using another React instance would break hooks.
await build({
  entryPoints: ['src/client.jsx'], bundle: true, format: 'cjs', platform: 'browser',
  outfile: 'lib/client.js', target: 'es2022', external: ['react'], minify: true,
  loader: { '.css': 'text' }, mainFields: ['main', 'module'],
  banner: { js: 'window.__ModuleLoader__.load({ id:' + JSON.stringify(name) + ', factory(require) { const module={exports:{}};' },
  footer: { js: ';return module.exports; } });' },
})

const licenses = ['@deepseek-ai/dsh-util-time/LICENSE', '@js-temporal/polyfill/LICENSE',
  'jsbi/LICENSE', 'rrule/LICENCE', 'tslib/LICENSE.txt']
writeFileSync('lib/NOTICES.txt', licenses.map(file =>
  file + '\n\n' + readFileSync('node_modules/' + file, 'utf8')).join('\n\n'))
