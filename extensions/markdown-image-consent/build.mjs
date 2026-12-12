// Build a private, explicit DSH --patch overlay. Never edit a DSH installation
// or an existing profile. The two upstream declarations below are not API.
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { imagePolicy } from './policy.mjs'
import { consentRenderer } from './renderer.mjs'

const version = '0.3.0-rc.1'
const clientName = '@deepseek-ai/dsh-client-ui-primitives'

function check(file, digest) {
  const data = readFileSync(file)
  if (createHash('sha256').update(data).digest('hex') !== digest) {
    throw new Error('Unsupported DSH artifact. No overlay was generated.')
  }
  return data.toString('utf8')
}
function manifest(file, name) {
  const pkg = JSON.parse(readFileSync(file, 'utf8'))
  if (pkg.name !== name || pkg.version !== version) throw new Error('DSH 0.3.0-rc.1 required.')
  return pkg
}

export function renderBundle(source) {
  function one(from, to) {
    const at = source.indexOf(from)
    if (at < 0 || at !== source.lastIndexOf(from)) throw new Error('Unexpected Markdown renderer.')
    source = source.slice(0, at) + to + source.slice(at + from.length)
  }
  // Use DSH's own normalized, allowlisted URL. Both image and imageReference
  // reach renderImage. Retain the original functions for all other content.
  one('function renderImage(url,alt,key,context){', 'function originalImage(url,alt,key,context){')
  one('function renderAnchor(url,children,key,glyph=true,streaming=false){',
    'if(globalThis.__DSH_BOOT__?.release?.version!==' + JSON.stringify(version) +
      ')throw new Error("Unsupported DSH image consent runtime");' +
      'const {renderImage,renderAnchor}=(' + consentRenderer.toString() + ')(react,(' +
      imagePolicy.toString() + ')(),url=>remoteImageUrl(sanitizeUrl(normalizeUri(url))),originalImage,originalAnchor);' +
      'function originalAnchor(url,children,key,glyph=true,streaming=false){')
  return source.replace('//# sourceMappingURL=client.js.map', '')
}

export function build(bin, target) {
  const cli = realpathSync(bin)
  const out = resolve(target)
  manifest(join(dirname(cli), '../package.json'), '@deepseek-ai/dsh')
  check(cli, 'd35e3bd512c438ff509e4b0d0a39fc63d07076d340ea9d6a2a848c3a7c7e74ce')
  const web = createRequire(cli).resolve('@deepseek-ai/dsh-web-app/package.json')
  manifest(web, '@deepseek-ai/dsh-web-app')
  check(join(dirname(web), 'cordis.patch.yml'), 'b35257903a28d7a94f44539cf0a05b4b8b8163165e52b98fab295323cb704773')
  const json = createRequire(web).resolve(clientName + '/package.json')
  const pkg = manifest(json, clientName)
  const dir = dirname(json)
  const lib = join(dir, 'lib')
  check(json, 'c53070e04cc4d27dfa25aec8bb9012b22f867296aa25d471d26f85e3ae7a47d7')
  check(join(dir, 'src/client/markdown/render.tsx'), 'a06b26937a2f15805bddc251affc8126f017b0e7a1cfc1ed1fbd84863af303f3')
  check(join(lib, 'index.js'), '7f019250a3ecdcba90703df4468a9439d47ec4c8a2799e5c5ba137531ce9e73b')
  const source = check(join(lib, 'client.js'), '61ee51dd5af12681961a3c2f7ad7d98596b721c663afb6682c0c3cb281213d2b')
  const client = renderBundle(source)
  // No recursive mkdir here: the caller must supply a new directory.
  mkdirSync(out, { mode: 0o700 })
  const overlay = join(out, 'ui')
  mkdirSync(join(overlay, 'lib'), { recursive: true })
  cpSync(join(dir, 'LICENSE'), join(overlay, 'LICENSE'))
  cpSync(join(dir, 'locale'), join(overlay, 'locale'), { recursive: true })
  cpSync(join(lib, 'assets'), join(overlay, 'lib/assets'), { recursive: true })
  for (const name of readdirSync(lib)) {
    if (name === 'index.js' || /^client\..+\.js$/.test(name)) {
      cpSync(join(lib, name), join(overlay, 'lib', name))
    }
  }
  // Keep DSH's module identity and asset paths in this private copy only.
  writeFileSync(join(overlay, 'package.json'), JSON.stringify({
    name: clientName, version, private: true, type: 'module', license: 'MIT',
    description: 'Local DSH UI with Tobkiri Markdown image consent',
    main: pkg.main, exports: pkg.exports, dsh: pkg.dsh, engines: { dsh: version },
  }, null, 2))
  writeFileSync(join(overlay, 'lib/client.js'), client)
  // Write the launch overlay last. A failed build has no usable --patch file.
  const patch = join(out, 'consent.patch.yml')
  writeFileSync(patch, JSON.stringify([
    { id: 'ui-primitives', name: clientName, disabled: true },
    { insert: [{ id: 'tobkiri-image-consent', name: './ui/lib/index.js' }] },
  ], null, 2))
  return patch
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4) throw new Error('Usage: node build.mjs /path/to/dsh/lib/bin.js NEW_DIRECTORY')
  build(process.argv[2], process.argv[3])
  console.log('DSH 0.3.0-rc.1 overlay prepared. No profile has been changed.')
}
