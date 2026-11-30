import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const workspace = require('@ningbainb/ningbainbdsh/workspace-aliases.json')
const { dependencies } = require('../package.json')
// A few similarly named workspace packages have an independently pinned upstream
// build on Desktop. Only aliases that resolve to a shipped local build migrate.
export const desktopPackageAliases = Object.freeze(Object.fromEntries(
  Object.entries(workspace).filter(([, local]) => Object.hasOwn(dependencies, local)),
))
const familyNames = new Map(Object.entries(workspace).map(([legacy, local]) => [local, desktopPackageAliases[legacy] ?? legacy]))
const legacyNames = new Map(Object.entries(desktopPackageAliases).map(([legacy, local]) => [local, legacy]))

export function legacyDesktopPackage(name) {
  return legacyNames.get(name)
}

export function canonicalDesktopPackage(name) {
  if (typeof name !== 'string' || !name.startsWith('@linxin666/')) return name
  const end = name.indexOf('/', name.indexOf('/') + 1)
  const root = end < 0 ? name : name.slice(0, end)
  return Object.hasOwn(desktopPackageAliases, root) ? desktopPackageAliases[root] + name.slice(root.length) : name
}

/** Select the Desktop build for a package provided by a family bundle. */
export function desktopFamilyPackage(name) {
  return familyNames.get(name) ?? canonicalDesktopPackage(name)
}

/** When a partially migrated profile contains both keys the canonical value wins. */
export function canonicalPackageEntries(values) {
  return Object.entries(values).filter(([name]) => {
    const canonical = canonicalDesktopPackage(name)
    return canonical === name || !Object.hasOwn(values, canonical)
  }).map(([name, value]) => [canonicalDesktopPackage(name), value])
}
