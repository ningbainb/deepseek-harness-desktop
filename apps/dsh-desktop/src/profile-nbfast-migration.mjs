import { isAlias, isMap, isScalar, isSeq, parseDocument, visit as visitYaml } from 'yaml'
import { canonicalDesktopPackage, desktopPackageAliases } from './desktop-package-identity.mjs'

export const NBFAST_PACKAGE = '@ningbainb/nbfast'
export const LEGACY_NBFAST_PACKAGES = Object.freeze(['@ningbainb/dsh-fast-ops', '@linxin666/dsh-fast-ops'])

function nbfastName(name) {
  return name === NBFAST_PACKAGE || LEGACY_NBFAST_PACKAGES.includes(name)
}

function renameLoaderName(doc, row) {
  const field = row.get('name', true)
  const value = isAlias(field) ? field.resolve(doc) : field
  if (!isScalar(value)) return false
  const target = nbfastName(value.value) ? NBFAST_PACKAGE : canonicalDesktopPackage(value.value)
  if (target === value.value && !(isAlias(field) && nbfastName(value.value))) return false
  if (isAlias(field)) {
    const replacement = doc.createNode(target)
    replacement.comment = field.comment
    replacement.commentBefore = field.commentBefore
    row.set('name', replacement)
    return true
  }
  // If another field shares this scalar, move its original value and anchor
  // to the first alias. Later aliases then continue to resolve to that value.
  if (value.anchor) {
    visitYaml(doc, { Alias(_, alias) {
      if (alias.resolve(doc) !== value) return
      const original = doc.createNode(value.value)
      original.anchor = value.anchor
      original.comment = alias.comment
      original.commentBefore = alias.commentBefore
      delete value.anchor
      return original
    } })
  }
  row.set('name', target)
  return true
}

// Patch IDs can be assigned by users; an override in the home layer may reference
// a mount declared in the profile layer. Collect identities before migrating either.
export function migrateDesktopPackagePatches(profile, home, managedBounds) {
  if (![...LEGACY_NBFAST_PACKAGES, NBFAST_PACKAGE, ...Object.keys(desktopPackageAliases)].some(name => profile?.includes(name) || home?.includes(name))) {
    return { profile, home }
  }
  const documents = [profile, home].map(source => source && parseDocument(source))
  const aliases = new Set()
  const other = new Set()
  const groups = new Map()
  const renamed = new Set()
  // A group's config contains loader entries. An ordinary plugin's config is
  // application data even when it contains objects with "id" or "name".
  function visit(doc, row, nested, declaration) {
    if (!isMap(row)) return
    if (renameLoaderName(doc, row)) renamed.add(doc)
    const id = row.get('id')
    const name = row.get('name')
    if (declaration && typeof id === 'string' && typeof name === 'string') {
      const owners = !nested && nbfastName(name) ? aliases : other
      owners.add(id)
    }
    const insert = row.get('insert', true)
    if (isSeq(insert)) {
      for (const child of insert.items) visit(doc, child, Boolean(id), true)
      return
    }
    if (declaration || row.has('group')) {
      if (row.get('group') === true) groups.set(id, name)
      else groups.delete(id)
    }
    const children = row.get('config', true)
    if (groups.has(id) && (!name || name === groups.get(id)) && isSeq(children)) {
      for (const child of children.items) visit(doc, child, true, true)
    }
  }
  for (const doc of documents) {
    if (!isSeq(doc?.contents)) continue
    for (const operation of doc.contents.items) visit(doc, operation, false, false)
  }
  return {
    profile: migrateNbfastPatch(profile, documents[0], aliases, other, renamed.has(documents[0]), managedBounds),
    home: migrateNbfastPatch(home, documents[1], aliases, other, renamed.has(documents[1])),
  }
}

// The desktop inserts one built-in with the persistent Cordis ID "fast-ops".
// User insertions of that entry become overrides, retaining YAML tags and settings.
function migrateNbfastPatch(source, doc, aliases, other, changed, managedBounds) {
  if (!doc || doc.errors.length || !isSeq(doc.contents)) return source
  let installed = false
  const operations = []
  for (const operation of doc.contents.items) {
    if (!isMap(operation)) {
      operations.push(operation)
      continue
    }
    const entries = operation.get('insert', true)
    if (!isSeq(entries)) {
      if (aliases.has(operation.get('id')) && operation.get('id') !== 'fast-ops'
        && (nbfastName(operation.get('name')) || (!operation.has('name') && !other.has(operation.get('id'))))) {
        operation.set('id', 'fast-ops')
        changed = true
      }
      operations.push(operation)
      continue
    }
    if (operation.get('id')) {
      operations.push(operation)
      continue
    }
    const insideManaged = managedBounds?.complete && operation.range[0] >= managedBounds.start && operation.range[0] < managedBounds.end
    // Keep declarations in source order: later entries can use YAML anchors
    // defined by a plugin that becomes a top-level override.
    const rows = entries.items
    entries.items = []
    operations.push(operation)
    let insert = entries
    for (const row of rows) {
      if (isMap(row) && nbfastName(row.get('name'))) {
        if (row.get('id') !== 'fast-ops') {
          row.set('id', 'fast-ops')
          changed = true
        }
        if (!insideManaged || installed) {
          operations.push(row)
          insert = undefined
          changed = true
          continue
        }
        installed = true
      }
      if (!insert) {
        const continuation = doc.createNode({ insert: [] })
        operations.push(continuation)
        insert = continuation.get('insert', true)
      }
      insert.items.push(row)
    }
  }
  if (!changed) return source
  doc.contents.items = operations
  return String(doc)
}
