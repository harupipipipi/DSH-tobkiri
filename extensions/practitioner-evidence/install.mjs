// Opt in from the target project's root. Never update or merge an existing skill.
import { copyFileSync, lstatSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const name = 'tobkiri-practitioner-evidence'
for (const path of ['.dsh', '.dsh/skills']) {
  const existing = lstatSync(path, { throwIfNoEntry: false })
  if (!existing) mkdirSync(path)
  else if (!existing.isDirectory()) throw new Error('Refusing non-directory or symlink: ' + path)
}
const target = join('.dsh', 'skills', name)
mkdirSync(target)
for (const dir of ['scripts', 'examples']) mkdirSync(join(target, dir))
// Copy the discovery entry last so an incomplete installation isn't advertised.
for (const file of ['scripts/plan.mjs', 'examples/market.md', 'examples/market.json', 'SKILL.md']) {
  copyFileSync(new URL('./' + name + '/' + file, import.meta.url), join(target, file))
}
console.log('Installed /' + name + ' in ' + target)
