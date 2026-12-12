import { readPluginMeta } from '../src/skill-market-sdk-adapter.mjs'
import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { desktopDisplayPaths, desktopDisplayResources, desktopDisplayStamp } from '../src/runtime-community-display.mjs'

/** Run after the staged runtime has been finalized. Never consult or modify a user profile. */
export async function writeDesktopDisplayIndex(nodeModulesRoot) {
  const paths = desktopDisplayPaths(nodeModulesRoot)
  if (!paths) throw new Error('Display metadata requires a physical unpacked Desktop runtime')
  const packages = Object.create(null)
  for (const entry of readdirSync(paths.official, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (!entry.isDirectory()) continue
    const name = '@deepseek-ai/' + entry.name
    const dir = join(paths.official, entry.name)
    const file = join(dir, 'package.json')
    try {
      if (!lstatSync(file).isFile()) continue
      const manifest = JSON.parse(readFileSync(file, 'utf8'))
      const specifiers = new Set([name])
      for (const key of Object.keys(manifest.exports ?? {})) {
        const suffix = /^\.\/(\w[\w.-]*)\/locale\//u.exec(key)?.[1]
        if (suffix) specifiers.add(name + '/' + suffix)
      }
      for (const specifier of specifiers) {
        const files = desktopDisplayResources(dir, specifier, manifest)
        if (!files) continue
        const resources = files.map(relative => desktopDisplayStamp(dir, relative))
        // The SDK resolves the package's own exports and enforces its icon and locale policy.
        const meta = readPluginMeta(specifier, pathToFileURL(file).href)
        if (meta && !meta.error) packages[specifier] = { version: manifest.version, resources, meta }
      }
    } catch {
      // An optional display resource cannot make a working package uninstallable.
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
