import { isMap, isSeq, parseDocument } from 'yaml'

export const NBFAST_PACKAGE = '@ningbainb/nbfast'
export const LEGACY_NBFAST_PACKAGES = Object.freeze(['@ningbainb/dsh-fast-ops', '@linxin666/dsh-fast-ops'])

function nbfastName(name) {
  return name === NBFAST_PACKAGE || LEGACY_NBFAST_PACKAGES.includes(name)
}

// Patch IDs can be assigned by users; an override in the home layer may reference
// a mount declared in the profile layer. Collect identities before migrating either.
export function migrateNbfastPatches(profile, home, managedBounds) {
  if (![...LEGACY_NBFAST_PACKAGES, NBFAST_PACKAGE].some(name => profile?.includes(name) || home?.includes(name))) {
    return { profile, home }
  }
  const documents = [profile, home].map(source => source && parseDocument(source))
  const aliases = new Set()
  const other = new Set()
  const groups = new Map()
  const nestedChanges = new Set()
  // A group's config contains loader entries. An ordinary plugin's config is
  // application data even when it contains objects with "id" or "name".
  function visit(doc, row, nested, declaration) {
    if (!isMap(row)) return
    const id = row.get('id')
    const name = row.get('name')
    if (declaration && typeof id === 'string' && typeof name === 'string') {
      const owners = !nested && nbfastName(name) ? aliases : other
      owners.add(id)
    }
    if (nested && LEGACY_NBFAST_PACKAGES.includes(name)) {
      row.set('name', NBFAST_PACKAGE)
      nestedChanges.add(doc)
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
    profile: migrateNbfastPatch(profile, documents[0], aliases, other, nestedChanges.has(documents[0]), managedBounds),
    home: migrateNbfastPatch(home, documents[1], aliases, other, nestedChanges.has(documents[1])),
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
      if (LEGACY_NBFAST_PACKAGES.includes(operation.get('name'))) {
        operation.set('name', NBFAST_PACKAGE)
        changed = true
      }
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
    const retained = []
    const overrides = []
    for (const row of entries.items) {
      if (!isMap(row) || !nbfastName(row.get('name'))) {
        retained.push(row)
        continue
      }
      if (insideManaged && !installed) {
        installed = true
        if (row.get('name') !== NBFAST_PACKAGE || row.get('id') !== 'fast-ops') {
          row.set('name', NBFAST_PACKAGE)
          row.set('id', 'fast-ops')
          changed = true
        }
        retained.push(row)
        continue
      }
      row.set('name', NBFAST_PACKAGE)
      row.set('id', 'fast-ops')
      overrides.push(row)
      changed = true
    }
    entries.items = retained
    // Keep even empty insert operations so comments/placement directives survive the migration.
    operations.push(operation, ...overrides)
  }
  if (!changed) return source
  doc.contents.items = operations
  return String(doc)
}
