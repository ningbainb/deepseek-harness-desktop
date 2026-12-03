import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve as resolvePath } from 'node:path'

const { parse } = createRequire(new URL('../apps/dsh-desktop/package.json', import.meta.url))('yaml')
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

// Aggregate sources use a fixed Cordis subset: root overrides and direct insert rows.
export function parsePatchRows(source, patchPath, errors) {
  const significant = []
  for (const [i, raw] of source.split(/\r?\n/).entries()) {
    const text = raw.trim().replace(/\s+#.*$/u, '')
    if (text && !text.startsWith('#')) {
      significant.push({
        text,
        line: i + 1,
        indent: raw.length - raw.trimStart().length,
      })
    }
  }
  const rows = []
  let insertIndent = null
  for (let i = 0; i < significant.length; i++) {
    const current = significant[i]
    if (current.indent === 0) insertIndent = null
    if (current.indent === 0 && current.text === '- insert:') {
      insertIndent = significant[i + 1]?.indent
      continue
    }
    if (current.indent !== 0 && current.indent !== insertIndent) continue
    const idMatch = current.text.match(/^-\s+id:\s*(['"]?)([\w.-]+)\1$/u)
    if (!idMatch) continue
    const row = { id: idMatch[2], operation: current.indent === 0 ? 'override' : 'insert' }
    let hasProperties = false
    while (significant[i + 1]?.indent > current.indent) {
      const property = significant[++i]
      if (property.indent !== current.indent + 2) continue
      hasProperties = true
      const name = property.text.match(/^name:\s*(['"]?)([^'"\s]+)\1$/u)
      if (name) row.name = name[2]
      if (/^disabled:/u.test(property.text)) row.disabled = !/^disabled:\s*false$/u.test(property.text)
    }
    if (!row.name && (row.operation === 'insert' || !hasProperties)) {
      errors.push(`${patchPath}:${current.line}: missing name for Cordis row "${row.id}"`)
    }
    rows.push(row)
  }
  return rows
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
  const rows = parsePatchRows(source, patchPath, errors)
  if (rows.length === 0) {
    errors.push(`no plugin rows parsed from ${patchPath}`)
    return
  }
  // The parser supplies mount metadata only. Cordis owns the row properties,
  // including nested config and the order of insertions and overrides.
  const firstOperation = source.search(/^-\s/m)
  const patch = source.slice(firstOperation).replace(/\n$/, '')
  blocks.push({ entry, via, rows, directory: pkgDir, patch })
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
