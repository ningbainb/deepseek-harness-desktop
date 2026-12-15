import { collectDisplayRecords } from '../src/display-index-records.mjs'
import { randomUUID } from 'node:crypto'
import { lstatSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { desktopDisplayPaths } from '../src/runtime-community-display.mjs'

/** Run after the staged runtime has been finalized. Never consult or modify a user profile. */
export async function writeDesktopDisplayIndex(nodeModulesRoot) {
  const paths = desktopDisplayPaths(nodeModulesRoot)
  if (!paths) throw new Error('Display metadata requires a physical unpacked Desktop runtime')
  const packages = Object.create(null)
  for (const scope of ['@deepseek-ai', '@ningbainb', '@linxin666']) {
    const directory = join(paths.modules, scope)
    if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) continue
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      if (!entry.isDirectory()) continue
      const name = scope + '/' + entry.name
      collectDisplayRecords(name, join(directory, entry.name), packages)
    }
  }
  const json = JSON.stringify({ format: 1, packages }) + '\n'
  const temporary = paths.index + '.' + randomUUID()
  writeFileSync(temporary, json, { flag: 'wx' })
  try { renameSync(temporary, paths.index) }
  catch (error) { unlinkSync(temporary); throw error }
  const names = Object.keys(packages)
  const subpaths = names.filter(name => name.split('/').length > 2).length
  return { packages: names.length - subpaths, subpaths, bytes: Buffer.byteLength(json) }
}
