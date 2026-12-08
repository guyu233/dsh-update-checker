/**
 * Repository checks that do not need a runtime:
 *   1. `node --check` every JavaScript file we ship or test.
 *   2. Confirm every path listed in package.json `files` exists.
 *
 * No dependencies, so this works before `npm install`.
 */

import { spawnSync } from 'node:child_process'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const roots = ['index.js', 'client.js', 'lib', 'test', 'scripts']
const extensions = new Set(['.js', '.mjs'])

async function collect(entry) {
  const path = join(root, entry)
  const info = await stat(path).catch(() => null)
  if (info === null) throw new Error(`missing ${entry}`)
  if (info.isFile()) return extensions.has(path.slice(path.lastIndexOf('.'))) ? [path] : []
  const files = []
  for (const item of await readdir(path, { withFileTypes: true })) {
    if (item.name === 'node_modules') continue
    files.push(...await collect(join(entry, item.name)))
  }
  return files
}

function checkSyntax(file) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  return result.status === 0 ? null : `${relative(root, file)}\n${result.stderr.trim()}`
}

async function checkPackageFiles() {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const missing = []
  for (const entry of manifest.files ?? []) {
    if (entry.includes('*')) {
      const directory = entry.slice(0, entry.lastIndexOf('/'))
      const files = await readdir(join(root, directory)).catch(() => [])
      if (files.length === 0) missing.push(entry)
      continue
    }
    const target = join(root, entry)
    const info = await stat(target).catch(() => null)
    if (info === null) missing.push(entry)
  }
  return missing
}

const files = (await Promise.all(roots.map(collect))).flat()
const failures = files.map(checkSyntax).filter((failure) => failure !== null)
const missing = await checkPackageFiles()

if (failures.length > 0) {
  console.error('syntax failures:\n' + failures.join('\n\n'))
}
if (missing.length > 0) {
  console.error('package files missing:\n' + missing.join('\n'))
}
if (failures.length > 0 || missing.length > 0) process.exit(1)

console.log(`checked ${files.length} JavaScript files; package files present`)
