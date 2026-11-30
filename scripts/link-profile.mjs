#!/usr/bin/env node
/**
 * Link every dsh-web-ui family plugin into the dsh profile's global
 * node_modules using its declared package identity and any retained aliases.
 *
 * The dsh loader resolves plugin rows (cordis.patch.yml `name:` entries) by
 * Node package resolution from the profile directory, which walks up through
 * ~/.dsh/profiles/node_modules — the layer where the official dsh packages
 * live. Plugins installed through `dsh plugin add` land in the profile's own
 * node_modules and resolve fine; the family links here make the same
 * resolution work for the aggregate bundles (web-ui-all / dsh-skins) whose
 * children are transitively resolved, and repair links left over from older
 * manual setups.
 *
 * Idempotent and safe to rerun: stale links pointing elsewhere are replaced,
 * new packages are added, unrelated entries are left untouched. Real files or
 * directories at a link path are never removed — they are reported and
 * skipped.
 *
 * Usage:
 *   node scripts/link-profile.mjs            # link/refresh the family
 *   node scripts/link-profile.mjs --dry-run  # report without changing
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs'
import { dirname, join, relative, resolve as resolvePath } from 'node:path'
import { homedir } from 'node:os'
import { familyPackageManifests } from './family-package-manifests.mjs'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolvePath(SCRIPT_DIR, '..')

/**
 * Pure decision logic for one link path: what should the caller do with the
 * entry currently sitting at the link path? No filesystem access, so it can
 * be unit-tested directly (see scripts/link-profile.test.mjs).
 *
 * @param {'missing'|'symlink'|'file'|'dir'} existing kind of entry at the link path
 * @param {string} target desired relative symlink target
 * @param {string|null} currentTarget current readlink() value, or null when
 *   the entry is not a symlink (or its link target could not be read)
 * @returns {'create'|'keep'|'replace'|'skip-report'}
 */
export function decideLinkAction(existing, target, currentTarget) {
  if (existing === 'missing') return 'create'
  if (existing === 'symlink') {
    return currentTarget === target ? 'keep' : 'replace'
  }
  // Real file or directory: never unlink it, just report and leave it alone.
  return 'skip-report'
}

function report(msg) {
  console.log(`[link-profile] ${msg}`)
}

const aliases = JSON.parse(readFileSync(join(REPO_ROOT, 'packages/dsh-ningbainbdsh/workspace-aliases.json'), 'utf8'))

/** Every family package: packages/* and packages/skins/* that has a package.json with a name. */
function familyPackages() {
  const found = []
  for (const manifest of familyPackageManifests(REPO_ROOT)) {
    let name
    try { name = JSON.parse(readFileSync(manifest, 'utf8')).name } catch { continue }
    if (/^@(ningbainb|linxin666)\/[a-z0-9-]+$/u.test(name)) {
      found.push({ name, dir: dirname(manifest) })
    }
  }
  const byName = new Map(found.map(pkg => [pkg.name, pkg.dir]))
  for (const [legacy, name] of Object.entries(aliases)) {
    if (byName.has(name)) found.push({ name: legacy, dir: byName.get(name) })
  }
  return found
}

function main() {
  const DRY = process.argv.includes('--dry-run')

  const HOME = process.env.HOME || homedir()
  if (!HOME) {
    report('cannot determine home directory (HOME is unset and os.homedir() is empty)')
    process.exit(1)
  }
  const PROFILES_NM = join(HOME, '.dsh', 'profiles', 'node_modules')

  const packages = familyPackages()
  report(`found ${packages.length} family package(s) under packages/`)
  if (DRY) report('--dry-run: no changes will be made')

  const scopes = new Set(packages.map(({ name }) => dirname(name)))
  for (const scope of scopes) {
    const directory = join(PROFILES_NM, scope)
    if (existsSync(directory)) continue
    if (DRY) report(`would create link dir: ${directory}`)
    else mkdirSync(directory, { recursive: true })
  }

  let changed = 0
  for (const { name, dir } of packages) {
    const linkPath = join(PROFILES_NM, name)
    // Windows without Developer Mode cannot create symlinks (EPERM), so this
    // machine uses directory junctions instead. Junctions require absolute
    // targets and readlink reports the absolute target, so the keep-check
    // compares against that same absolute value on win32.
    const WIN32 = process.platform === 'win32'
    const target = WIN32 ? dir : relative(dirname(linkPath), dir) // keep links relative, like the official ones
    let existing = 'missing'
    let linkIsJunctionDir = false
    try {
      const st = lstatSync(linkPath)
      existing = st.isSymbolicLink() ? 'symlink' : st.isDirectory() ? 'dir' : 'file'
      // Windows junctions report as both a symlink and a directory under lstat.
      if (existing === 'symlink' && st.isDirectory()) linkIsJunctionDir = true
    } catch {}
    let current = null
    if (existing === 'symlink') {
      try { current = readlinkSync(linkPath) } catch {}
    }
    const action = decideLinkAction(existing, target, current)
    if (action === 'keep') continue // already correct
    if (action === 'skip-report') {
      if (DRY) {
        report(`would skip ${name} (not a symlink)`)
      } else {
        report(`skipped (not a symlink, untouched): ${linkPath}`)
      }
      continue
    }
    if (action === 'create') {
      if (DRY) { report(`would link ${name} -> ${target}`); changed++; continue }
      symlinkSync(target, linkPath, WIN32 ? 'junction' : undefined)
      report(`linked ${name} -> ${target}`)
    } else {
      if (DRY) { report(`would replace ${name} -> ${current ?? '(broken)'}`); changed++; continue }
      // Windows junctions are directory reparse points; unlink EPERMs, so rmdir.
      if (linkIsJunctionDir) rmdirSync(linkPath)
      else unlinkSync(linkPath)
      symlinkSync(target, linkPath, WIN32 ? 'junction' : undefined)
      report(`replaced ${name} -> ${target} (was ${current ?? '(broken)'})`)
    }
    changed++
  }

  // Report stale family links (pointing outside this repo) so the user can
  // clean them by hand if needed.
  const knownNames = new Set(packages.map(pkg => pkg.name))
  const stale = []
  for (const scope of scopes) {
    const directory = join(PROFILES_NM, scope)
    if (!existsSync(directory)) continue
    for (const entry of readdirSync(directory)) {
      const name = scope + '/' + entry
      if (knownNames.has(name)) continue
      let target
      try { target = readlinkSync(join(directory, entry)) } catch { continue }
      if (!resolvePath(directory, target).startsWith(REPO_ROOT)) stale.push({ entry: name, target })
    }
  }
  if (stale.length) {
    for (const s of stale) report(`stale (untouched): ${s.entry} -> ${s.target}`)
  }

  report(changed === 0 ? 'nothing to do' : `${changed} link(s) ${DRY ? 'would be ' : ''}updated`)
}

// Run only when invoked as the entry script, so the module can be imported
// (e.g. by the unit tests) without touching the real profile.
if (resolvePath(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  main()
}
