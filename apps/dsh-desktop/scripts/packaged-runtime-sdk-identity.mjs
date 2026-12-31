import { createHash } from 'node:crypto'
import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const asar = createRequire(require.resolve('electron-builder/package.json'))('@electron/asar')
const APP_BOOT_PACKAGE = '@deepseek-ai/dsh-app-boot'
export const REQUIRED_UNPACKED_RUNTIME_FILES = Object.freeze([
  'package.json',
  ...['runtime-launcher.mjs', 'runtime-account-callback.mjs', 'runtime-renderer-bootstrap.mjs', 'runtime-wire-stream.mjs', 'runtime-legacy-settings.mjs', 'window-chrome.mjs', 'navigation-policy.mjs', 'runtime-startup-timing.mjs', 'runtime-shutdown-control.mjs', 'runtime-stream-drain.mjs', 'modal-reveal.mjs'].map(name => `src/${name}`),
  'src/runtime-market-team-compat.mjs',
  'src/desktop-profile-identity.mjs',
  'src/runtime-review-device-gate.mjs',
  'runtime-support/community-plugin-index.json',
  'runtime-support/context-model-prices.json.gz',
])

function assertWithinPayload(root, target) {
  const location = relative(root, target)
  if (isAbsolute(location) || location === '..' || location.startsWith(`..${sep}`)) {
    throw new Error(`packaged Runtime identity resolves outside the payload: ${target}`)
  }
}

// pnpm can flatten the shared workflow module to its canonical name while
// keeping the plugins under aliases. Never fall back to the build workspace.
export async function verifyPackagedWorkflowLeaves(modules, dependencies) {
  const root = await realpath(modules)
  const paths = new Map()
  for (const [alias, spec] of Object.entries(dependencies)) {
    if (!alias.startsWith('dsh-legacy-')) continue
    const match = /^npm:(@deepseek-ai\/dsh-([a-z0-9-]+))@([0-9a-z.-]+)$/u.exec(spec)
    if (!match || alias !== 'dsh-legacy-' + match[2]) throw new Error('Invalid workflow alias ' + alias)
    const [, name, suffix, version] = match
    let directory = join(modules, alias)
    try { await lstat(directory) } catch (error) {
      // The three executable adapters import their alias directly.
      if (error.code !== 'ENOENT' || !['workflow', 'client-ui-workflow-run'].includes(suffix)) throw error
      directory = join(modules, name)
    }
    const filename = join(directory, 'package.json')
    assertWithinPayload(root, await realpath(filename))
    const manifest = JSON.parse(await readFile(filename, 'utf8'))
    if (manifest.name !== name || manifest.version !== version) throw new Error('Packaged workflow identity mismatch for ' + alias)
    const entry = await realpath(join(directory, 'lib', 'index.js'))
    assertWithinPayload(root, entry)
    const metadata = await stat(entry)
    if (!metadata.isFile() || !metadata.size) throw new Error('Missing packaged workflow entry for ' + alias)
    paths.set(name, filename)
  }
  return paths
}

// Resolve from the actual consumer. An installed top-level SDK can coexist
// with an incompatible nested copy or disappear during packaging.
export async function verifyRuntimePeerIdentity(manifest, version, payloadModules) {
  const desktop = createRequire(manifest)
  const sdk = createRequire(desktop.resolve('@deepseek-ai/dsh/package.json'))
  const root = payloadModules && await realpath(payloadModules)
  const pairs = [
    ['dsh-sdk-jsonrpc-server', 'dsh-sdk-protocol'],
    ['dsh-cua', 'dsh-ptc-runtime-node'],
    ['dsh-tool-registry-native', 'dsh-tools'],
    ['dsh-agent', 'dsh-session'],
    ['dsh-api-session-controller', 'dsh-session-search', 'dsh-web-app'],
    ['dsh-session-search-sqlite', 'dsh-session-search', 'dsh-base'],
    ['dsh-tool-session-query', 'dsh-session-search', 'dsh-experimental-session-search'],
  ]
  for (const [consumer, peer, parent] of pairs) {
    const from = parent ? createRequire(sdk.resolve('@deepseek-ai/' + parent + '/package.json')) : sdk
    const anchor = await realpath(from.resolve('@deepseek-ai/' + consumer + '/package.json'))
    const name = '@deepseek-ai/' + peer
    const resolved = await realpath(createRequire(anchor).resolve(name + '/package.json'))
    if (root) {
      assertWithinPayload(root, anchor)
      assertWithinPayload(root, resolved)
    }
    const installed = JSON.parse(await readFile(resolved, 'utf8'))
    if (installed.name !== name || installed.version !== version
      || resolved !== await realpath(desktop.resolve(name + '/package.json'))) {
      throw new Error('Runtime SDK peer mismatch for ' + consumer + ' -> ' + name + '@' + version)
    }
  }
  return pairs.length
}

export async function verifyRuntimeSdkModuleIdentity(launcherPath) {
  const desktopRequire = createRequire(launcherPath)
  const cliManifest = desktopRequire.resolve('@deepseek-ai/dsh/package.json')
  const cliRequire = createRequire(cliManifest)
  const baseRequire = createRequire(cliRequire.resolve('@deepseek-ai/dsh-base/package.json'))
  const anchors = [
    ['launcher', launcherPath],
    ['profile', join(dirname(launcherPath), '..', 'package.json')],
    ['cli', cliManifest],
    ['profile-boot', cliRequire.resolve('@deepseek-ai/dsh/profile-boot')],
    ['web-app', cliRequire.resolve('@deepseek-ai/dsh-web-app')],
    ['hmr', cliRequire.resolve('@deepseek-ai/dsh-hmr')],
    ['config-editor', baseRequire.resolve('@deepseek-ai/dsh-config-editor')],
    ['plugin-manager', baseRequire.resolve('@deepseek-ai/dsh-plugin-manager')],
  ]
  const modulesRoot = await realpath(join(dirname(launcherPath), '..', 'node_modules'))
  const canonicalURL = pathToFileURL(await realpath(desktopRequire.resolve(APP_BOOT_PACKAGE))).href
  let bootModule
  const consumers = []
  for (const [consumer, anchor] of anchors) {
    assertWithinPayload(modulesRoot, await realpath(consumer === 'launcher' || consumer === 'profile'
      ? desktopRequire.resolve(APP_BOOT_PACKAGE) : anchor))
    const resolvedPath = createRequire(anchor).resolve(APP_BOOT_PACKAGE)
    const canonicalPath = await realpath(resolvedPath)
    assertWithinPayload(modulesRoot, canonicalPath)
    const consumerURL = pathToFileURL(canonicalPath).href
    if (consumerURL !== canonicalURL) {
      throw new Error(`packaged Runtime SDK module identity mismatch for ${consumer}: ${consumerURL} !== ${canonicalURL}`)
    }
    const currentModule = await import(pathToFileURL(resolvedPath).href)
    if (bootModule !== undefined && currentModule !== bootModule) {
      throw new Error(`packaged Runtime SDK module object mismatch for ${consumer}`)
    }
    bootModule = currentModule
    consumers.push({ consumer, canonicalURL: consumerURL })
  }
  for (const name of ['boot', 'PluginPackages', 'loadProfileDirectory', 'prepareProfilePatches']) {
    if (typeof bootModule[name] !== 'function') throw new Error(`packaged Runtime SDK export is missing: ${name}`)
  }
  return { canonicalURL, consumers }
}

export async function verifyPackagedRuntimeSdkIdentity(resources, { expectedManifest, sourceDirectory } = {}) {
  const archivePath = join(resources, 'app.asar')
  const unpackedRoot = await realpath(join(resources, 'app.asar.unpacked'))
  asar.uncache(archivePath)
  const runtimeFiles = new Set(REQUIRED_UNPACKED_RUNTIME_FILES)
  if (sourceDirectory !== undefined) {
    for (const entry of await readdir(sourceDirectory, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const name = relative(sourceDirectory, join(entry.parentPath, entry.name)).replaceAll('\\', '/')
      if (name.endsWith('.map') || name.split('/').includes('test')) continue
      runtimeFiles.add(`src/${name}`)
    }
  }
  for (const archiveEntry of asar.listPackage(archivePath)) {
    const name = archiveEntry.replace(/^[/\\]/u, '').replaceAll('\\', '/')
    if (!name.startsWith('src/')) continue
    const entry = asar.statFile(archivePath, join(...name.split('/')))
    if (!entry.files) runtimeFiles.add(name)
  }
  for (const name of runtimeFiles) {
    let entry
    try { entry = asar.statFile(archivePath, join(...name.split('/'))) } catch {}
    if (!entry || entry.files || entry.link || entry.unpacked !== true) {
      throw new Error(`ASAR required unpacked Runtime file missing: ${name}`)
    }
    const target = await realpath(join(unpackedRoot, ...name.split('/')))
    assertWithinPayload(unpackedRoot, target)
    const contents = await readFile(target)
    if (entry.integrity?.algorithm !== 'SHA256' || contents.length !== entry.size
      || createHash('sha256').update(contents).digest('hex') !== entry.integrity.hash) {
      throw new Error(`unpacked Runtime file integrity mismatch: ${name}`)
    }
  }
  const launcherPath = join(unpackedRoot, 'src', 'runtime-launcher.mjs')
  const manifest = createRequire(launcherPath)('../package.json')
  if (manifest.name !== '@ningbainb/dsh-desktop' || typeof manifest.version !== 'string'
    || (expectedManifest !== undefined && (manifest.name !== expectedManifest.name || manifest.version !== expectedManifest.version))) {
    throw new Error('unpacked Runtime Desktop manifest identity mismatch')
  }
  return { launcherPath, runtimeFiles: [...runtimeFiles], ...await verifyRuntimeSdkModuleIdentity(launcherPath) }
}
