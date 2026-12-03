import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve as resolvePath } from 'node:path'
import { pathToFileURL } from 'node:url'

const desktop = createRequire(new URL('../apps/dsh-desktop/package.json', import.meta.url))
const { parse } = desktop('yaml')
const { parseEntryYaml, stringifyEntryYaml } = await import(pathToFileURL(desktop.resolve('@deepseek-ai/cordis-plugin-include')).href)
const manifestSections = new Set(['children', 'patchFrom', 'deps', 'externalRows', 'self'])

/** Read the ordered dependency and patch lists shared by the generator and baseline gate. */
export function parseManifest(ymlPath) {
  const manifest = { patchFrom: [], deps: [], externalRows: [], self: null }
  let document
  try {
    document = parse(readFileSync(ymlPath, 'utf8'), { schema: 'failsafe' })
  } catch (cause) {
    throw new Error(`Cannot read aggregate manifest ${ymlPath}: ${cause.message}`, { cause })
  }
  if (document !== null && (typeof document !== 'object' || Array.isArray(document))) {
    throw new TypeError(`${ymlPath}: aggregate manifest must be a mapping`)
  }
  for (const [section, items] of Object.entries(document ?? {})) {
    if (!manifestSections.has(section)) continue
    if (!Array.isArray(items) || items.some(item => typeof item !== 'string' || !item.trim() || /[\0\r\n]/u.test(item))) {
      throw new TypeError(`${ymlPath}: "${section}" must be a list of single-line strings`)
    }
    const entries = items.map(item => item.trim())
    if (section === 'children') {
      manifest.patchFrom.push(...entries)
      manifest.deps.push(...entries)
    } else if (section === 'self') {
      for (const entry of entries) {
        if (manifest.self !== null && manifest.self !== entry) {
          console.warn(`aggregate.yml defines several self entries (${manifest.self}, ${entry}); keeping the last one`)
        }
        manifest.self = entry
      }
    } else {
      manifest[section].push(...entries)
    }
  }
  return manifest
}

export function parseCordisPatch(source) {
  const patch = parseEntryYaml(source ?? '')
  if (patch == null) return []
  if (!Array.isArray(patch)) throw new TypeError('Cordis patch must be a list')
  return patch
}

/** Keep complete loader operations and identify the rows contributed by each source. */
export function inspectCordisPatch(source, patchPath, errors) {
  const rows = []
  try {
    const operations = parseCordisPatch(source)
    for (const [index, operation] of operations.entries()) {
      if (!operation || typeof operation !== 'object' || Array.isArray(operation)) {
        throw new TypeError(`operation ${index + 1} must be a mapping`)
      }
      const { id, name, insert, disabled } = operation
      if (insert !== undefined) {
        if (!Array.isArray(insert)) throw new TypeError(`operation ${index + 1} has a non-list insert`)
        if (id) continue // A targeted insert does not contribute a top-level package mount.
        for (const entry of insert) {
          if (typeof entry?.id !== 'string' || (!entry.group && typeof entry.name !== 'string')) {
            throw new TypeError(`operation ${index + 1} has an insert without an id or package name`)
          }
          rows.push({ id: entry.id, operation: 'insert', name: entry.name,
            ...(entry.disabled !== undefined ? { disabled: entry.disabled } : {}) })
        }
      } else if (typeof id === 'string') {
        rows.push({ id, operation: 'override', ...(name === undefined ? {} : { name }),
          ...(disabled === undefined ? {} : { disabled }) })
      }
    }
    return { operations, rows }
  } catch (error) {
    errors.push(`${patchPath}: ${error.message}`)
    return { operations: [], rows: [] }
  }
}

/**
 * Collect patch rows for one patchFrom entry. Aggregates expand recursively
 * (cycle-guarded); leaf bundles contribute the rows parsed from their own
 * cordis.patch.yml. Every block remembers its leaf entry and the chain of
 * aggregate entries it was reached through, for the comment headers.
 */
function collectRows(pkgDir, entry, via, visited, errors, blocks) {
  const manifestPath = join(pkgDir, 'aggregate.yml')
  if (existsSync(manifestPath)) {
    if (visited.has(pkgDir)) {
      errors.push(`aggregate cycle: ${[...visited, pkgDir].join(' -> ')}`)
      return
    }
    visited.add(pkgDir)
    const manifest = parseManifest(manifestPath)
    for (const sub of manifest.patchFrom) {
      const subDir = resolvePath(pkgDir, sub)
      if (!existsSync(subDir)) {
        errors.push(`patchFrom target not found: ${manifestPath} -> ${sub} (${subDir})`)
        continue
      }
      collectRows(subDir, sub, [...via, entry], visited, errors, blocks)
    }
    visited.delete(pkgDir)
    return
  }
  const patchPath = join(pkgDir, 'cordis.patch.yml')
  if (!existsSync(patchPath)) {
    errors.push(`patchFrom target has no cordis.patch.yml: ${pkgDir} (via ${[...via, entry].join(' -> ')})`)
    return
  }
  const source = readFileSync(patchPath, 'utf8').replace(/\r\n/g, '\n')
  const { operations, rows } = inspectCordisPatch(source, patchPath, errors)
  if (operations.length === 0) {
    errors.push(`no plugin rows parsed from ${patchPath}`)
    return
  }
  // The parser supplies mount metadata only. Cordis owns the row properties,
  // including nested config and the order of insertions and overrides.
  const firstOperation = source.search(/^-\s/m)
  // Prefer original bytes for ordinary block sources. A flow source needs
  // conversion to join other root operations in the generated block list.
  const patch = (firstOperation < 0 || /^\.\.\.[ \t]*(?:#.*)?$/mu.test(source)
    ? stringifyEntryYaml(operations) : source.slice(firstOperation)).replace(/\n$/, '')
  blocks.push({ entry, via, operations, rows, directory: pkgDir, patch })
}

export function collectPatchBlocks(pkgDir, manifest, errors) {
  const blocks = []
  const visited = new Set()
  for (const entry of manifest.patchFrom) {
    const target = resolvePath(pkgDir, entry)
    if (!existsSync(target)) {
      errors.push(`patchFrom target not found: ${join(pkgDir, 'aggregate.yml')} -> ${entry} (${target})`)
      continue
    }
    collectRows(target, entry, [], visited, errors, blocks)
  }
  return blocks
}

/** Resolve manifest entries to their package names (read from each child's package.json). */
export function resolveEntries(pkgDir, entries, section, errors) {
  const resolved = []
  for (const entry of entries) {
    const depDir = resolvePath(pkgDir, entry)
    const pkgPath = join(depDir, 'package.json')
    if (!existsSync(pkgPath)) {
      errors.push(`${section} target has no package.json: ${join(pkgDir, 'aggregate.yml')} -> ${entry} (${pkgPath})`)
      continue
    }
    let name
    try {
      name = JSON.parse(readFileSync(pkgPath, 'utf8')).name
    } catch (e) {
      errors.push(`cannot read ${pkgPath}: ${e.message}`)
      continue
    }
    if (!name) {
      errors.push(`no "name" field in ${pkgPath}`)
      continue
    }
    resolved.push({ name, entry })
  }
  return resolved
}
