import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { desktopDisplayResources, desktopDisplayStamp } from './runtime-community-display.mjs'
import { readPluginMeta } from './skill-market-sdk-adapter.mjs'

/** Build presentation only, using the public SDK on the package's own exported resources. */
export function collectDisplayRecords(name, dir, records) {
  const file = join(dir, 'package.json')
  try {
    if (!lstatSync(file).isFile()) return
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
      const meta = readPluginMeta(specifier, pathToFileURL(file).href)
      if (meta && !meta.error) records[specifier] = { version: manifest.version, resources, meta }
    }
  } catch {
    // Leave unfamiliar layouts and diagnostics to the live SDK.
  }
}
