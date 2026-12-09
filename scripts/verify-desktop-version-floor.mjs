#!/usr/bin/env node
// Guards against the main branch shipping a Desktop version older than the
// latest released desktop-vX.Y.Z tag (the 3.0.9/main divergence regression).
// Comparison is semantic: versions are parsed into numeric triples instead of
// compared as strings. Prerelease tags never raise the floor.
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { DESKTOP_700_TAG, STABLE_DESKTOP_TAG_PREFIX, compareDesktopVersionCores, parseDesktopVersionCore, stableDesktopTagForVersion, stableDesktopVersionFromTag } from '../website/desktop-release-version.mjs'

const execFileAsync = promisify(execFile)

export const DESKTOP_MANIFEST = new URL('../apps/dsh-desktop/package.json', import.meta.url)

export function latestStableDesktopVersion(tags) {
  let latestVersion
  let latestCore
  for (const tag of tags ?? []) {
    const version = stableDesktopVersionFromTag(tag)
    if (version === undefined) continue
    const candidate = parseDesktopVersionCore(version)
    if (!latestCore || compareDesktopVersionCores(latestCore, candidate) < 0) {
      latestVersion = version
      latestCore = candidate
    }
  }
  return latestVersion
}

/** Pure floor decision so tests and the CLI share one comparison path. */
export function evaluateDesktopVersionFloor({ version, tags }) {
  const current = parseDesktopVersionCore(typeof version === 'string' ? version.trim() : version)
  if (current === undefined) throw new Error(`invalid desktop version: ${JSON.stringify(version)}`)
  const floor = latestStableDesktopVersion(tags)
  return { current: version, floor, ok: floor === undefined || compareDesktopVersionCores(current, parseDesktopVersionCore(floor)) >= 0 }
}

async function listGitTags() {
  const patterns = [`${STABLE_DESKTOP_TAG_PREFIX}*`, DESKTOP_700_TAG]
  const { stdout: local } = await execFileAsync('git', ['tag', '--list', ...patterns], { encoding: 'utf8' })
  const tags = local.split(/\r?\n/u).filter(Boolean)
  const { stdout: shallow } = await execFileAsync('git', ['rev-parse', '--is-shallow-repository'], { encoding: 'utf8' })
  if (shallow.trim() === 'false') return tags
  const { stdout: remotes } = await execFileAsync('git', ['remote'], { encoding: 'utf8' })
  if (!remotes.trim().split(/\r?\n/u).includes('origin')) return tags

  const refPrefix = 'refs/tags/'
  const { stdout } = await execFileAsync(
    'git',
    ['ls-remote', '--tags', '--refs', 'origin', ...patterns.map(pattern => `${refPrefix}${pattern}`)],
    { encoding: 'utf8' },
  ).catch(() => { throw new Error('Unable to verify Desktop release tags from origin') })
  for (const line of stdout.split(/\r?\n/u)) {
    const ref = line.split('\t')[1]
    if (ref?.startsWith(refPrefix)) tags.push(ref.slice(refPrefix.length))
  }
  return tags
}

async function resolveFloorFromRepository({ readText = readFile } = {}) {
  const manifest = JSON.parse(await readText(DESKTOP_MANIFEST, 'utf8'))
  return evaluateDesktopVersionFloor({ version: manifest.version, tags: await listGitTags() })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { current, floor, ok } = await resolveFloorFromRepository()
  if (floor === undefined) {
    console.log(`desktop version ${current}: no released desktop-vX.Y.Z tag found; floor check skipped`)
  } else if (ok) {
    console.log(`desktop version ${current} satisfies the ${floor} release floor`)
  } else {
    console.error(`desktop version ${current} is older than the latest release tag ${stableDesktopTagForVersion(floor)}`)
    console.error('Raise apps/dsh-desktop/package.json to at least the released version.')
    process.exitCode = 1
  }
}
