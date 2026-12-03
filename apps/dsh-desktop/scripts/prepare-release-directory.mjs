import { readdir, rm } from 'node:fs/promises'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { UPDATE_CHANNELS, updaterMetadataFileFor } from '../src/release-channel-contract.mjs'

const APP_DIRECTORY = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_RELEASE_DIRECTORY = join(APP_DIRECTORY, 'dist')
const GENERATED_RELEASE_FILES = new Set([
  ...['win32', 'darwin', 'linux'].flatMap(platform =>
    UPDATE_CHANNELS.map(channel => updaterMetadataFileFor(channel, platform))),
  'SHA256SUMS.txt',
  'SHA256SUMS-macos.txt',
  'SHA256SUMS-linux.txt',
  'release-manifest.json',
  'release-notes.md',
  'runtime-prune-report.json',
  'distribution-artifacts-linux-x64.json',
  'distribution-artifacts-macos-arm64.json',
  'builder-effective-config.yaml',
  'builder-debug.yml',
])

function isGeneratedReleaseFile(name) {
  return GENERATED_RELEASE_FILES.has(name)
    || /^acceptance-evidence(?:-[0-9a-f]{7,40})?\.json$/u.test(name)
    || /^DeepSeek-Harness-Desktop-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?-arm64\.(?:dmg|zip)(?:\.blockmap)?$/u.test(name)
    || /^DeepSeek-Harness-Desktop-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?-(?:x86_64\.AppImage|amd64\.deb)(?:\.blockmap)?$/u.test(name)
    || extname(name).toLowerCase() === '.exe'
    || name.toLowerCase().endsWith('.exe.blockmap')
}

/**
 * Remove only generated top-level release outputs and the exact electron-builder staging folder.
 * The release directory is a build output, not a source or user-data directory.
 */
export async function prepareReleaseDirectory(directory = DEFAULT_RELEASE_DIRECTORY) {
  const normalizedDirectory = resolve(directory)
  let entries
  try {
    entries = await readdir(normalizedDirectory, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }

  const removed = []
  for (const entry of entries) {
    if (!entry.isFile() || !isGeneratedReleaseFile(entry.name)) continue
    await rm(join(normalizedDirectory, entry.name), { force: true })
    removed.push(entry.name)
  }

  for (const name of ['win-unpacked', 'mac', 'mac-arm64', 'linux-unpacked']) {
    if (!entries.some((entry) => entry.isDirectory() && entry.name === name)) continue
    await rm(join(normalizedDirectory, name), { recursive: true, force: true })
    removed.push(name)
  }
  return removed
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const removed = await prepareReleaseDirectory()
  console.log(`prepared release directory: removed ${removed.length} generated output(s)`)
}
