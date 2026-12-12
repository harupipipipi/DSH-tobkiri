import { closeSync, fstatSync, lstatSync, openSync, readdirSync, writeFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { join } from 'node:path'

export const name = 'tobkiri-scaffold'
export const inject = ['profileContext', 'cmdlineArgs', 'appReady', 'appExit']

const usage = 'Usage: dsh --profile tobkiri-scaffold create --name my-plugin --out empty-directory'
const json = value => JSON.stringify(value, null, 2) + '\n'

// Intentionally narrower than npm names. The destination is one existing
// directory below the invocation's physical working directory, never a path.
function isSlug(text) {
  return typeof text === 'string' && text.length <= 63 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(text)
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(text)
}

function template(id, directory) {
  return {
    'package.json': json({ name: id, version: '0.0.0', private: true, type: 'module', exports: './index.js' }),
    'index.js': `export const name = '${id}'

export function apply(ctx) {
  console.log('[${id}] plugin loaded!')
}
`,
    // JSON is a YAML subset. Quote the absolute path as data, not YAML syntax.
    'cordis.yml': json([{ insert: [{ id: 'local-' + id, name: join(directory, 'index.js') }] }]),
  }
}

function same(a, b) {
  return a.ino !== 0n && a.dev === b.dev && a.ino === b.ino
}

function create(id, out) {
  const cwd = process.cwd()
  const directory = join(cwd, out)
  const files = template(id, directory)
  const inspect = path => lstatSync(path, { bigint: true })
  const target = inspect(directory)
  if (!target.isDirectory() || target.isSymbolicLink()) throw Error('not a directory')

  // In this one-shot CLI only, pin relative opens to the checked directory.
  // A parent being renamed cannot redirect them through a replacement link.
  // Do not yield or call plugin code while the working directory is changed.
  process.chdir(directory)
  try {
    if (!same(target, inspect('.')) || readdirSync('.').length !== 0) throw Error('not empty')
    const reserved = new Map()
    try {
      // Reserve every filename before writing any content. Never truncate,
      // replace or unlink even on failure: another writer may own a path now.
      for (const filename of Object.keys(files)) reserved.set(filename, openSync(filename, 'wx', 0o600))
      for (const [filename, fd] of reserved) writeFileSync(fd, files[filename], 'utf8')
      if (!same(target, inspect(directory)) || readdirSync('.').length !== reserved.size) throw Error('changed')
      for (const [filename, fd] of reserved) {
        const file = inspect(filename)
        if (!file.isFile() || file.nlink !== 1n || !same(file, fstatSync(fd, { bigint: true }))) throw Error('changed')
      }
    } finally {
      for (const fd of reserved.values()) closeSync(fd)
    }
  } finally {
    process.chdir(cwd)
  }
}

export function main(args) {
  if (args.length === 1 && ['-h', '--help'].includes(args[0])) {
    console.log(usage)
    return 0
  }
  const [command, nameFlag, id, outFlag, out] = args
  if (args.length !== 5 || command !== 'create' || nameFlag !== '--name' || outFlag !== '--out'
    || !isSlug(id) || isBuiltin(id) || id === name || id === 'dsh' || !isSlug(out)) {
    console.error(usage)
    return 2
  }
  try {
    create(id, out)
  } catch {
    console.error('Not generated. Use an existing, empty, writable directory (no links). Check for partial files before retrying.')
    return 1
  }
  console.log('Created ' + out + '/{package.json,index.js,cordis.yml}. Not loaded or installed.')
  return 0
}

export function apply(ctx) {
  const profile = ctx.profileContext
  if (profile.name !== name || profile.startedBundles.length || profile.overlayPaths.length) {
    throw Error('Use the dedicated tobkiri-scaffold profile without overlays.')
  }
  ctx.effect(() => ctx.appReady.onReady(() => ctx.appExit(main(ctx.cmdlineArgs.get()))))
}
