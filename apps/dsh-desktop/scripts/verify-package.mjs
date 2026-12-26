import { spawnSync } from 'node:child_process'
import { access, readdir, readFile, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import YAML from 'yaml'
import sharp from 'sharp'

import afterPack from './after-pack.cjs'
import credentialHygiene from './packaged-credential-hygiene.cjs'
import { verifyAsarIntegrity } from './verify-asar-integrity.mjs'
import { verifyBrandingAssets } from './verify-branding-assets.mjs'
import {
  macBundleRootFromResources,
  parseVerifyPackageArguments,
  resolvePackagedResourcesPath,
  verifyMacPackagedSurface,
} from './verify-package-mac.mjs'
import {
  linuxAppRootFromResources,
  verifyLinuxPackagedSurface,
} from './verify-package-linux.mjs'

import { selectManagedGitRelease, verifyManagedGitInstall } from '../src/managed-git.mjs'
import { MANAGED_GIT_MANIFEST } from '../src/managed-git-manifest.mjs'
import {
  BUILTIN_SKIN_IDS,
  DSH_BOOT_RUNTIME_PACKAGES,
  MANAGED_RUNTIME_PACKAGES,
  packagePathSegments,
} from '../src/profile.mjs'
import { verifyPackagedRuntimeCriticalFiles, verifyWindowsSharpBinding } from './packaged-runtime-integrity.mjs'
import { verifyPackagedRuntimeSdkIdentity, verifyPackagedWorkflowLeaves, verifyRuntimePeerIdentity } from './packaged-runtime-sdk-identity.mjs'
import { verifyPackagedWorkspaceAliases } from './verify-packaged-workspace-aliases.mjs'
import { assertPackagedUpdateIdentity } from '../src/update-identity.mjs'
import { isTelemetryConfiguration, parseTelemetryEndpoint, TELEMETRY_CONFIG_FILE_NAME } from '../src/telemetry-config.mjs'
import { createCommunityQrImage } from '../src/community.mjs'
import {
  assessRuntimeSupport,
  normalizeKnownGoodRuntimeEvidence,
  readRuntimePackageVersion,
  readRuntimeSupportMatrix,
  STABLE_RUNTIME_MATRIX_STATUSES,
  verifyRuntimeFileEvidence,
} from '../src/runtime-support-policy.mjs'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const parsedArguments = parseVerifyPackageArguments(process.argv.slice(2))
const allowMissingUpdateMetadata = parsedArguments.allowMissingUpdateMetadata
const TARGET_PLATFORM = Object.freeze({
  platform: parsedArguments.platform,
  arch: parsedArguments.arch,
})
const resources = await resolvePackagedResourcesPath({
  appDir,
  parsed: parsedArguments,
})
await credentialHygiene.verifyPackagedCredentials(join(resources, 'app.asar.unpacked', 'node_modules'))
await credentialHygiene.verifyPrivateReleaseFiles(resources)
const communityQr = await createCommunityQrImage(resources)
if (TARGET_PLATFORM.platform === 'win32') {
  const host = join(resources, 'dsh-runtime-console.exe')
  await access(host)
  if (process.platform === 'win32') {
    // Invalid arguments exercise the packaged entry point without starting a Runtime.
    const probe = spawnSync(host, [], { windowsHide: true, timeout: 10_000 })
    if (probe.status !== 2) throw new Error('Packaged Windows console host did not start and reject an empty invocation')
  }
}
if (!communityQr || communityQr !== await createCommunityQrImage()) {
  throw new Error('packaged QQ group QR does not match the website source image')
}
const desktopManifest = JSON.parse(await readFile(join(appDir, 'package.json'), 'utf8'))
const unpackedModules = join(resources, 'app.asar.unpacked', 'node_modules')
const packagingConfig = YAML.parse(await readFile(join(appDir, 'electron-builder.yml'), 'utf8'))
const { packageSupportsPlatform, verifyWindowsAstPayload, verifyWindowsOfficePayload } = afterPack
const ELECTRON_LOCALES = Object.freeze(['en-US.pak', 'zh-CN.pak', 'zh-TW.pak'])
const requiredPackages = [
  ...DSH_BOOT_RUNTIME_PACKAGES,
  '@deepseek-ai/dsh-host-directory-picker',
  'electron-updater',
  'fflate',
  'node-pty',
  'pnpm',
  'semver',
  '@tencent-connect/dsh-qqbot',
  '@tencent-connect/qqbot-connector',
  '@tencent-connect/qqbot-nodejs',
  '@xterm/addon-fit',
  '@xterm/xterm',
  'qrcode',
  'ssh2',
  'ws',
  ...MANAGED_RUNTIME_PACKAGES,
]
const EXACT_PACKAGED_INTEGRATIONS = Object.freeze([
  '@deepseek-ai/dsh-user-approval',
  '@tencent-connect/dsh-qqbot',
])
const REQUIRED_NATIVE_BINDINGS = Object.freeze({
  'darwin-arm64': Object.freeze([
    '@img/sharp-darwin-arm64',
    '@napi-rs/canvas-darwin-arm64',
    '@img/sharp-libvips-darwin-arm64',
    '@koromix/koffi-darwin-arm64',
    '@vscode/ripgrep-darwin-arm64',
    'lightningcss-darwin-arm64',
    'node-addon-require-builtin-darwin-arm64',
  ]),
  'win32-x64': Object.freeze([
    '@img/sharp-win32-x64',
    '@napi-rs/canvas-win32-x64-msvc',
    '@koromix/koffi-win32-x64',
    '@vscode/ripgrep-win32-x64',
    'lightningcss-win32-x64-msvc',
    'node-addon-require-builtin-win32-x64-msvc',
  ]),
  'linux-x64': Object.freeze([
    '@img/sharp-linux-x64',
    '@napi-rs/canvas-linux-x64-gnu',
    '@img/sharp-libvips-linux-x64',
    '@koromix/koffi-linux-x64',
    '@vscode/ripgrep-linux-x64',
    'lightningcss-linux-x64-gnu',
    'node-addon-require-builtin-linux-x64-gnu',
    '@deepseek-ai/node-addon-system-linux-x64',
  ]),
})
const requiredNativeBindings = REQUIRED_NATIVE_BINDINGS[
  `${TARGET_PLATFORM.platform}-${TARGET_PLATFORM.arch}`
] ?? []
requiredPackages.push(...requiredNativeBindings, '@napi-rs/canvas')

const packagedWorkflows = await verifyPackagedWorkflowLeaves(unpackedModules, desktopManifest.dependencies)
for (const packageName of requiredPackages) {
  const manifestPath = packagedWorkflows.get(packageName) ?? join(unpackedModules, ...packagePathSegments(packageName), 'package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  if (manifest.name !== packageName) throw new Error(`packaged manifest mismatch for ${packageName}`)
  if (
    EXACT_PACKAGED_INTEGRATIONS.includes(packageName)
    && manifest.version !== desktopManifest.dependencies?.[packageName]
  ) {
    throw new Error(`packaged integration version mismatch for ${packageName}`)
  }
}

// This Desktop-only adapter is a native ESM workspace package rather than a compiled
// `lib/index.js` plugin. Assert its real entry point so a pruned empty directory cannot
// satisfy the package-name inventory while making the packaged Runtime unbootable.
await access(join(
  unpackedModules,
  '@ningbainb',
  'dsh-desktop-pipe-webserver',
  'lib',
  'index.mjs',
))

if (TARGET_PLATFORM.platform === 'win32' && TARGET_PLATFORM.arch === 'x64') {
  await verifyWindowsAstPayload(unpackedModules)
  await verifyWindowsOfficePayload(unpackedModules)
  await verifyWindowsSharpBinding(unpackedModules)
  await access(join(
    unpackedModules,
    '@koromix',
    'koffi-win32-x64',
    'win32_x64',
    'koffi.node',
  ))
  await access(join(
    unpackedModules,
    'lightningcss-win32-x64-msvc',
    'lightningcss.win32-x64-msvc.node',
  ))
  await access(join(unpackedModules, '@vscode', 'ripgrep-win32-x64', 'bin', 'rg.exe'))
  await access(join(
    unpackedModules,
    'node-addon-require-builtin-win32-x64-msvc',
    'prebuilt',
    'win32-x64-msvc-napi-v9.node',
  ))
}

if (TARGET_PLATFORM.platform === process.platform && TARGET_PLATFORM.arch === process.arch) {
  const loadDocumentDependency = createRequire(join(unpackedModules, '@ningbainb', 'dsh-doc-ingest', 'package.json'))
  const { createCanvas } = loadDocumentDependency('@napi-rs/canvas')
  const pageRaster = createCanvas(2, 2).toBuffer('image/png')
  if (pageRaster.subarray(1, 4).toString() !== 'PNG') throw new Error('Packaged document rasterizer did not produce PNG')
  await import(pathToFileURL(join(unpackedModules, 'koffi', 'index.js')).href)
  await import(pathToFileURL(join(unpackedModules, 'sharp', 'dist', 'index.mjs')).href)
  await import(pathToFileURL(join(unpackedModules, 'lightningcss', 'node', 'index.mjs')).href)
  await import(pathToFileURL(join(unpackedModules, '@vscode', 'ripgrep', 'lib', 'index.js')).href)
  await import(pathToFileURL(join(
    unpackedModules,
    'node-addon-require-builtin',
    'lib',
    'index.js',
  )).href)
}

await access(join(unpackedModules, '@deepseek-ai', 'dsh', 'lib', 'bin.js'))
const packagedRuntimeEvidence = normalizeKnownGoodRuntimeEvidence(JSON.parse(await readFile(
  join(resources, 'runtime-support', 'known-good.json'),
  'utf8',
)))
const packagedRuntimeVersion = await readRuntimePackageVersion({
  cliPath: join(unpackedModules, '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
  readFile,
})
if (packagedRuntimeVersion !== packagedRuntimeEvidence.runtimeVersion) {
  throw new Error('packaged Runtime package version does not match Known Good evidence')
}

const packagedPackageDirectories = []
for (const entry of await readdir(unpackedModules, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue
  const entryRoot = join(unpackedModules, entry.name)
  if (!entry.name.startsWith('@')) {
    packagedPackageDirectories.push(entryRoot)
    continue
  }
  for (const child of await readdir(entryRoot, { withFileTypes: true })) {
    if (child.isDirectory()) packagedPackageDirectories.push(join(entryRoot, child.name))
  }
}
for (const packageRoot of packagedPackageDirectories) {
  let manifest
  try {
    manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) continue
    throw error
  }
  if (!packageSupportsPlatform(manifest, TARGET_PLATFORM)) {
    throw new Error(`packaged Runtime retains a foreign-platform package: ${manifest.name}`)
  }
}

if (TARGET_PLATFORM.platform !== 'darwin') {
  const electronLocales = (await readdir(join(resources, '..', 'locales')))
    .filter(file => file.endsWith('.pak'))
    .toSorted()
  if (JSON.stringify(electronLocales) !== JSON.stringify([...ELECTRON_LOCALES].toSorted())) {
    throw new Error(`packaged Electron locales differ from the supported set: ${electronLocales.join(', ')}`)
  }
}
const packagedRuntimeFileHashes = await verifyRuntimeFileEvidence({
  cliPath: join(unpackedModules, '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
  expectedFileHashes: packagedRuntimeEvidence.fileHashes,
  readFile,
})
const packagedRuntimeMatrix = await readRuntimeSupportMatrix(
  join(resources, 'runtime-support', 'supported-runtimes.json'),
  { readFile },
)
const packagedRuntimeAssessment = assessRuntimeSupport(packagedRuntimeMatrix, {
  upstreamVersion: packagedRuntimeVersion,
  providerId: packagedRuntimeEvidence.providerId,
  desktopVersion: packagedRuntimeEvidence.desktopVersion,
  integrity: packagedRuntimeEvidence.integrity,
  lockfileSha256: packagedRuntimeEvidence.lockfile.sha256,
  fileHashes: packagedRuntimeFileHashes,
  patchEvidence: packagedRuntimeEvidence.patches,
})
if (!STABLE_RUNTIME_MATRIX_STATUSES.includes(packagedRuntimeAssessment.status)) {
  throw new Error(`packaged Runtime support matrix is not Stable eligible: ${packagedRuntimeAssessment.reason}`)
}
if (TARGET_PLATFORM.platform === 'win32') {
  const packagedManagedGitRelease = selectManagedGitRelease(MANAGED_GIT_MANIFEST, {
    platform: 'win32',
    arch: 'x64',
  })
  if (packagedManagedGitRelease === null) throw new Error('packaged managed Git release is missing')
  const packagedManagedGit = await verifyManagedGitInstall({
    userDataDirectory: resources,
    release: packagedManagedGitRelease,
  })
  if (packagedManagedGit.version !== packagedManagedGitRelease.version) {
    throw new Error('packaged managed Git version does not match its reviewed manifest')
  }
  await access(join(resources, 'managed-git', 'current', 'LICENSE.txt'))
}
await access(join(unpackedModules, 'pnpm', 'bin', 'pnpm.mjs'))
await verifyPackagedRuntimeCriticalFiles(unpackedModules)
const skinCenterRoot = join(unpackedModules, '@linxin666', 'dsh-client-ui-skin-center')
const skinCenterManifest = JSON.parse(await readFile(join(skinCenterRoot, 'package.json'), 'utf8'))
if (skinCenterManifest.name !== '@linxin666/dsh-client-ui-skin-center') {
  throw new Error('packaged Skin Center manifest has an unexpected package name')
}
await access(join(skinCenterRoot, 'lib', 'index.js'))
await access(join(skinCenterRoot, 'lib', 'client.js'))
const skinCenterBundle = await readFile(join(skinCenterRoot, 'cordis.patch.yml'), 'utf8')
if (!/- id: ui-skin-center\s+name: '@linxin666\/dsh-client-ui-skin-center'/u.test(skinCenterBundle)) {
  throw new Error('packaged Skin Center bundle patch is missing its host plugin row')
}
const skinCenterHost = await readFile(join(skinCenterRoot, 'lib', 'index.js'), 'utf8')
if (
  !skinCenterHost.includes('/api/skin-center/v2')
  || !skinCenterHost.includes('/catalog')
  || !skinCenterHost.includes('skin-center-active.json')
) {
  throw new Error('packaged Skin Center does not include the v2 catalog and active-selection host')
}

function skinAssetPath(skinRoot, asset, label) {
  if (typeof asset !== 'string' || asset.length === 0) {
    throw new Error(`Skin Center ${label} must be a non-empty relative path`)
  }
  const candidate = resolve(skinRoot, asset)
  const pathFromRoot = relative(skinRoot, candidate)
  if (pathFromRoot.length === 0 || pathFromRoot.startsWith('..') || isAbsolute(pathFromRoot)) {
    throw new Error(`Skin Center ${label} escapes its skin asset directory`)
  }
  return candidate
}

const packagedSkinIds = (await readdir(join(skinCenterRoot, 'skins'), { withFileTypes: true }))
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name)
  .toSorted()
const expectedSkinIds = [...BUILTIN_SKIN_IDS].toSorted()
if (new Set(expectedSkinIds).size !== expectedSkinIds.length) {
  throw new Error('Desktop built-in Skin Center catalog contains duplicate ids')
}
if (JSON.stringify(packagedSkinIds) !== JSON.stringify(expectedSkinIds)) {
  throw new Error(`packaged Skin Center catalog differs from Desktop profile: ${packagedSkinIds.join(', ')}`)
}
for (const skinId of BUILTIN_SKIN_IDS) {
  const skinRoot = join(skinCenterRoot, 'skins', skinId)
  const manifest = JSON.parse(await readFile(join(skinRoot, 'skin.json'), 'utf8'))
  if (manifest.id !== skinId) throw new Error(`bundled Skin Center manifest mismatch for ${skinId}`)
  if (manifest.skinManifestVersion !== 2) {
    throw new Error(`bundled Skin Center manifest is not v2 for ${skinId}`)
  }
  const stylesheet = manifest.contributes?.stylesheet
  await access(skinAssetPath(skinRoot, stylesheet, `${skinId} stylesheet`))
  for (const [name, asset] of [
    ['patches stylesheet', manifest.contributes?.patches],
    ['client hook', manifest.facets?.client?.entry],
    ['light preview', manifest.preview?.light],
    ['dark preview', manifest.preview?.dark],
  ]) {
    if (asset === undefined) continue
    const packagedAssetPath = skinAssetPath(skinRoot, asset, `${skinId} ${name}`)
    await access(packagedAssetPath)
    if (name === 'light preview' || name === 'dark preview') {
      const metadata = await sharp(packagedAssetPath).metadata()
      if ((metadata.width ?? 0) > 1440 || (metadata.height ?? 0) > 900) {
        throw new Error(`packaged Skin Center preview exceeds 1440x900 for ${skinId}`)
      }
    }
  }
}
try {
  const demoEntries = await readdir(
    join(unpackedModules, 'cytoscape-fcose', 'demo'),
    { recursive: true, withFileTypes: true },
  )
  if (demoEntries.some(entry => entry.isFile())) {
    throw new Error('packaged Runtime still contains cytoscape-fcose demo assets')
  }
} catch (error) {
  if (error?.code !== 'ENOENT') throw error
}
const retiredSkinCarrierRoot = join(unpackedModules, '@linxin666', 'dsh-skins')
const retiredSkinCarrier = JSON.parse(await readFile(join(retiredSkinCarrierRoot, 'package.json'), 'utf8'))
if (retiredSkinCarrier.name !== '@linxin666/dsh-skins') {
  throw new Error('packaged retired skin carrier manifest has an unexpected package name')
}
if (typeof retiredSkinCarrier.dependencies?.['@linxin666/dsh-client-ui-skin-center'] !== 'string') {
  throw new Error('packaged retired skin carrier no longer depends on Skin Center v2')
}
try {
  await access(join(retiredSkinCarrierRoot, 'skins'))
  throw new Error('packaged retired skin carrier still contains obsolete nested skin assets')
} catch (error) {
  if (error?.code !== 'ENOENT') throw error
}
const petRoot = join(unpackedModules, ...packagePathSegments('@linxin666/dsh-pet'))
await access(join(petRoot, 'lib', 'client.js'))
await access(join(petRoot, 'assets', 'whale', 'pet.json'))
await access(join(petRoot, 'assets', 'whale', 'spritesheet.webp'))
const sshRoot = join(unpackedModules, ...packagePathSegments('@ningbainb/dsh-ssh'))
const sshClientPath = join(sshRoot, 'lib', 'client.js')
const sshClient = await readFile(sshClientPath, 'utf8')
const sshClientBytes = (await stat(sshClientPath)).size
if (sshClientBytes > 250_000 || sshClient.includes('CoreBrowserTerminal')) {
  throw new Error(`packaged SSH client eagerly bundles xterm (${sshClientBytes} bytes)`)
}
await access(join(unpackedModules, '@xterm', 'xterm', 'lib', 'xterm.js'))
await access(join(unpackedModules, '@xterm', 'addon-fit', 'lib', 'addon-fit.js'))
if (TARGET_PLATFORM.platform === 'win32') {
  await access(join(unpackedModules, 'node-pty', 'prebuilds', 'win32-x64', 'conpty.node'))
  await access(join(unpackedModules, 'node-pty', 'prebuilds', 'win32-x64', 'conpty', 'conpty.dll'))
}
const aggregateClient = await readFile(join(unpackedModules, '@ningbainb', 'dsh-web-ui-all', 'lib', 'client.js'), 'utf8')
const suiteDirectory = join(unpackedModules, '@ningbainb', 'ningbainbdsh')
for (const file of ['catalog.json', 'workspace-aliases.json', 'NOTICE.md', 'desktop.patch.yml', 'cordis.patch.yml']) {
  const [installed, source] = await Promise.all([
    readFile(join(suiteDirectory, file), 'utf8'),
    readFile(join(appDir, '../../packages/dsh-ningbainbdsh', file), 'utf8'),
  ])
  if (installed.replaceAll('\r\n', '\n') !== source.replaceAll('\r\n', '\n')) {
    throw new Error('Packaged ningbainbdsh differs from generated ' + file)
  }
}
const aggregateNavigator = aggregateClient
if (!aggregateNavigator.includes('positionNavigator') || !aggregateNavigator.includes('[data-composer-seat]') || /bottom\s*:\s*80px/u.test(aggregateNavigator)) {
  throw new Error('packaged web UI aggregate is missing composer-aware conversation navigation')
}
const aggregatePatch = await readFile(
  join(unpackedModules, '@ningbainb', 'dsh-web-ui-all', 'cordis.patch.yml'),
  'utf8',
)
const aggregateInsertions = YAML.parse(aggregatePatch).flatMap(entry => entry.insert ?? [])
if (!aggregateInsertions.some(entry => entry.id === 'ui-mode-switcher' && entry.name === '@ningbainb/dsh-client-ui-mode-switcher')) {
  throw new Error('packaged web UI aggregate is missing the Desktop mode switcher')
}
for (const retiredPackage of ['dsh-client-runtime', 'dsh-host-apiproxy']) {
  try {
    await access(join(unpackedModules, '@deepseek-ai', retiredPackage, 'package.json'))
    throw new Error(`packaged Runtime still contains retired @deepseek-ai/${retiredPackage}`)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

const PACKAGED_PATCH_CONTRACTS = Object.freeze([
  Object.freeze({
    packageName: '@linxin666/dsh-client-ui-community-plugins',
    file: Object.freeze(['lib', 'index.js']),
    required: Object.freeze(['settings.installSection', 'const COMMUNITY_PLUGINS_SETTINGS_NAMESPACE = "community-plugins"']),
    forbidden: Object.freeze(['installSettingsSection', 'settingsNamespace']),
  }),
  Object.freeze({
    packageName: '@linxin666/dsh-desktop-launcher',
    file: Object.freeze(['lib', 'index.js']),
    required: Object.freeze(['settings.installSection']),
    forbidden: Object.freeze(['installSettingsSection', 'settingsNamespace']),
  }),
  Object.freeze({
    packageName: '@linxin666/dsh-desktop-launcher',
    file: Object.freeze(['lib', 'client.js']),
    required: Object.freeze([
      'const platform = ["@deepseek-ai/dsh-client", "-store"].join("");',
      'engine = require(platform);',
      'const createSnapshotStore = engine.createSnapshotStore;',
    ]),
    forbidden: Object.freeze(['@deepseek-ai/dsh-client-runtime/client']),
  }),
  Object.freeze({
    packageName: 'dsh-better-sidebar',
    file: Object.freeze(['lib', 'index.js']),
    required: Object.freeze(['const ns = SIDEBAR_PREFS_NS']),
    forbidden: Object.freeze(['settingsNamespace']),
  }),
  Object.freeze({
    packageName: 'dsh-better-sidebar',
    file: Object.freeze(['lib', 'client.js']),
    required: Object.freeze([
      '@deepseek-ai/dsh-client-ui-primitives',
      'shellContext',
      'installLayoutCompatibilityAnchors',
      '[data-rightbar-col]',
    ]),
    forbidden: Object.freeze(['@deepseek-ai/dsh-client-runtime/client']),
  }),
  Object.freeze({
    packageName: 'dsh-better-sidebar',
    file: Object.freeze(['package.json']),
    required: Object.freeze(['@deepseek-ai/dsh-client-ui-renderer']),
    forbidden: Object.freeze(['@deepseek-ai/dsh-client-runtime']),
  }),
  Object.freeze({
    packageName: '@linxin666/dsh-chat-recovery',
    file: Object.freeze(['lib', 'client.js']),
    required: Object.freeze(['ctx.uiConversation', 'chat.legacy', 'sessions.create']),
    forbidden: Object.freeze(['connectWorkspace', '@deepseek-ai/dsh-client-runtime/client']),
  }),
  Object.freeze({
    packageName: '@linxin666/dsh-chat-recovery',
    file: Object.freeze(['package.json']),
    required: Object.freeze([
      '@deepseek-ai/dsh-api-session-controller',
      '@deepseek-ai/dsh-client-ui-chat',
      '@deepseek-ai/dsh-client-ui-conversation',
      '@deepseek-ai/dsh-client-ui-renderer',
      '@deepseek-ai/dsh-client-ui-session',
    ]),
    forbidden: Object.freeze(['@deepseek-ai/dsh-client-runtime', '@deepseek-ai/dsh-client-connection']),
  }),
])
for (const contract of PACKAGED_PATCH_CONTRACTS) {
  const packagedPath = join(
    unpackedModules,
    ...packagePathSegments(contract.packageName),
    ...contract.file,
  )
  const source = await readFile(packagedPath, 'utf8')
  for (const marker of contract.required) {
    if (!source.includes(marker)) {
      throw new Error(`packaged ${contract.packageName} is missing required DSH 0.1.5 marker: ${marker}`)
    }
  }
  for (const marker of contract.forbidden) {
    if (source.includes(marker)) {
      throw new Error(`packaged ${contract.packageName} retains retired DSH API marker: ${marker}`)
    }
  }
}

const packagedTaskBoard = await import(pathToFileURL(join(unpackedModules, '@ningbainb', 'dsh-client-ui-task-board', 'lib', 'index.js')).href)
const packagedGitGraph = await import(pathToFileURL(join(unpackedModules, '@ningbainb', 'dsh-client-ui-git-graph', 'lib', 'index.js')).href)
for (const [name, value] of [
  ['Task Board WorktreeExecutionCoordinator', packagedTaskBoard.WorktreeExecutionCoordinator],
  ['Task Board EvidenceReviewService', packagedTaskBoard.EvidenceReviewService],
  ['Git Graph WorktreeHostService', packagedGitGraph.WorktreeHostService],
  ['Git Graph WorktreeWorkspaceRegistry', packagedGitGraph.WorktreeWorkspaceRegistry],
]) {
  if (typeof value !== 'function') throw new Error(`packaged runtime is missing ${name}`)
}
const aionRoot = join(unpackedModules, '@ningbainb', 'dsh-client-ui-aionui-panel')
const aionManifest = JSON.parse(await readFile(join(aionRoot, 'package.json'), 'utf8'))
const aionHost = await readFile(join(aionRoot, 'lib', 'index.js'), 'utf8')
const aionClient = await readFile(join(aionRoot, 'lib', 'client.js'), 'utf8')
const desktopCompatRoot = join(unpackedModules, '@ningbainb', 'dsh-desktop-compat')
const desktopCompatHost = await readFile(join(desktopCompatRoot, 'lib', 'index.js'), 'utf8')
// The 0.4 adapters import exact legacy npm aliases and generated shared chunks.
// Resolve from the unpacked app to catch flattened or pruned dependencies.
const resolveCompat = createRequire(join(desktopCompatRoot, 'package.json'))
for (const [entry, symbol] of [
  ['workspace-directory', 'attachProjectSession'],
  ['workflow-ptc', 'default'],
  ['tool-workflow', 'apply'],
  ['tool-ralph', 'apply'],
]) {
  const filename = resolveCompat.resolve('@ningbainb/dsh-desktop-compat/' + entry)
  const local = relative(desktopCompatRoot, filename)
  if (isAbsolute(local) || local.startsWith('..')) throw new Error(`Desktop compatibility entry escaped its package: ${entry}`)
  const loaded = await import(pathToFileURL(filename).href)
  if (typeof loaded[symbol] !== 'function') throw new Error(`Desktop compatibility entry is incomplete: ${entry}`)
}
const desktopOpenPolicy = await import(pathToFileURL(join(desktopCompatRoot, 'lib', 'workspace-file-open-policy.js')).href)
if (
  aionManifest.dsh?.compatibility?.capabilities?.includes('workspace-files.open') !== true
  || aionHost.includes('/aionui-panel/desktop-open-target')
  || !aionClient.includes('openWorkspaceFile')
  || !aionClient.includes('workspace-files.open')
) {
  throw new Error('packaged Aion panel is missing its public Desktop SDK external-open client flow')
}
if (
  !desktopCompatHost.includes('/desktop/workspace-file-open-target')
  || !desktopCompatHost.includes('resolveByPath')
  || desktopOpenPolicy.isSafeDesktopWorkspaceFileOpenPath('README.md') !== true
  || desktopOpenPolicy.isSafeDesktopWorkspaceFileOpenPath('payload.cmd') !== false
) {
  throw new Error('packaged Desktop compat bundle is missing the workspace native-open authority')
}
const particlePackageRoot = join(unpackedModules, '@linxin666', 'dsh-particle-theme')
await access(join(particlePackageRoot, 'lib', 'index.js'))
await access(join(particlePackageRoot, 'lib', 'client.js'))
const particlePatch = await readFile(join(particlePackageRoot, 'cordis.patch.yml'), 'utf8')
if (!/- id: particle-theme\s+name: '@linxin666\/dsh-particle-theme'/u.test(particlePatch)) {
  throw new Error('packaged particle theme patch is missing')
}
const settingsBridge = await readFile(
  join(unpackedModules, '@ningbainb', 'dsh-client-ui-web-ui-settings', 'lib', 'index.js'),
  'utf8',
)
if (!settingsBridge.includes('"particle-theme"')) {
  throw new Error('packaged settings bridge is missing the particle-theme namespace')
}
await access(join(resources, 'app.asar'))
console.log(`verified ${await verifyPackagedWorkspaceAliases(resources)} relocatable workspace package entry points`)
const peerCount = await verifyRuntimePeerIdentity(
  join(unpackedModules, '..', 'package.json'), desktopManifest.dependencies['@deepseek-ai/dsh'], unpackedModules,
)
console.log('verified ' + peerCount + ' runtime SDK peer bindings inside the unpacked payload')
const packagedSdkIdentity = await verifyPackagedRuntimeSdkIdentity(resources, {
  expectedManifest: desktopManifest,
  sourceDirectory: join(appDir, 'src'),
})
console.log(`verified ${packagedSdkIdentity.runtimeFiles.length} physical unpacked Runtime files and ${packagedSdkIdentity.consumers.length} SDK consumers sharing ${packagedSdkIdentity.canonicalURL}`)
console.log(`verified SHA256 integrity for ${verifyAsarIntegrity(join(resources, 'app.asar'), {
  applicationFiles: packagingConfig.files,
  requiredFiles: ['runtime-support/community-plugin-known-issues.json', 'runtime-support/context-model-prices.NOTICE.txt'],
})} packed ASAR files`)
await access(join(resources, 'app-icon.png'))
await verifyBrandingAssets(appDir, { resources })
const telemetryConfiguration = JSON.parse(await readFile(join(resources, TELEMETRY_CONFIG_FILE_NAME), 'utf8'))
if (!isTelemetryConfiguration(telemetryConfiguration)) {
  throw new Error('packaged anonymous metrics configuration is invalid')
}
if (telemetryConfiguration.endpoint.length > 0) {
  if (telemetryConfiguration.officialBuild !== true) {
    throw new Error('packaged anonymous metrics endpoint requires an official build')
  }
  if (!parseTelemetryEndpoint(telemetryConfiguration.endpoint)) {
    throw new Error('packaged anonymous metrics endpoint is invalid')
  }
} else if (telemetryConfiguration.officialBuild !== false) {
  throw new Error('packaged anonymous metrics official build is missing its endpoint')
}
const updateShutdownProtocol = await readFile(join(resources, 'update-shutdown-v1'), 'utf8')
if (updateShutdownProtocol.trim() !== 'dsh-desktop-update-shutdown-protocol=1') {
  throw new Error('packaged update shutdown protocol marker is invalid')
}
const updateShutdownReceipt = await readFile(join(resources, 'update-shutdown-v2'), 'utf8')
if (updateShutdownReceipt.trim() !== 'dsh-desktop-update-shutdown-receipt=2') {
  throw new Error('packaged update shutdown receipt marker is invalid')
}
const installerUpgradeProtocol = await readFile(join(resources, 'installer-upgrade-v3'), 'utf8')
if (installerUpgradeProtocol.trim() !== 'dsh-desktop-installer-upgrade=3') {
  throw new Error('packaged installer upgrade marker is invalid')
}
if (!allowMissingUpdateMetadata) await assertPackagedUpdateIdentity(join(resources, 'app-update.yml'))

// electron-builder only refreshes builder-effective-config.yaml when stdout is a
// TTY, so that file is commonly stale in CI. Validate the same config file the
// successful package command consumed instead of trusting a leftover artifact.
if (packagingConfig.compression !== 'normal') {
  throw new Error('packaging config must use normal compression for bounded install latency')
}
if (JSON.stringify(packagingConfig.electronLanguages) !== JSON.stringify(
  ELECTRON_LOCALES.map(locale => locale.slice(0, -'.pak'.length)),
)) {
  throw new Error('packaging config Electron locale allowlist is invalid')
}
if (!packagingConfig.protocols?.some((entry) => entry.schemes?.includes('dsh-community'))) {
  throw new Error('packaging config is missing the dsh-community protocol registration')
}
if (!packagingConfig.fileAssociations?.some((entry) => entry.ext === 'dshpreset' && entry.role === 'Editor')) {
  throw new Error('packaging config is missing the review-only .dshpreset association')
}
if (!packagingConfig.files?.includes('runtime-support/community-plugin-known-issues.json')) {
  throw new Error('packaging config is missing the community plugin known-issues evidence')
}
if (!packagingConfig.files.includes('runtime-support/community-plugin-index.json')) {
  throw new Error('packaging config is missing the community plugin index')
}
if (!packagingConfig.extraResources?.some((entry) => entry.to === TELEMETRY_CONFIG_FILE_NAME)) {
  throw new Error('packaging config is missing the anonymous metrics resource')
}
for (const runtimeSupportResource of [
  'runtime-support/supported-runtimes.json',
  'runtime-support/known-good.json',
]) {
  if (!packagingConfig.extraResources?.some((entry) => entry.to === runtimeSupportResource)) {
    throw new Error(`packaging config is missing the Runtime support resource ${runtimeSupportResource}`)
  }
}
if (TARGET_PLATFORM.platform === 'win32') {
  const extraResourceEntries = [
    ...(Array.isArray(packagingConfig.extraResources) ? packagingConfig.extraResources : []),
    ...(Array.isArray(packagingConfig.win?.extraResources) ? packagingConfig.win.extraResources : []),
  ]
  if (!extraResourceEntries.some((entry) => entry.to === 'managed-git/current')) {
    throw new Error('packaging config is missing the bundled managed Git resource')
  }
  if (Array.isArray(packagingConfig.extraResources)
    && packagingConfig.extraResources.some((entry) => entry.to === 'managed-git/current')) {
    throw new Error('bundled managed Git must stay a Windows extra resource')
  }
} else if (
  TARGET_PLATFORM.platform === 'darwin'
  && packagingConfig.mac?.extraResources?.some((entry) => entry.to === 'managed-git/current')
) {
  throw new Error('macOS packaging config must not bundle MinGit')
} else if (
  TARGET_PLATFORM.platform === 'linux'
  && packagingConfig.linux?.extraResources?.some((entry) => entry.to === 'managed-git/current')
) {
  throw new Error('Linux packaging config must not bundle MinGit')
}

if (TARGET_PLATFORM.platform === 'darwin') {
  await verifyMacPackagedSurface({
    bundleRoot: macBundleRootFromResources(resources),
    resources,
    unpackedModules,
    appId: packagingConfig.appId,
    productName: packagingConfig.productName,
    electronLanguages: packagingConfig.electronLanguages,
  })
}

if (TARGET_PLATFORM.platform === 'linux') {
  await verifyLinuxPackagedSurface({
    appRoot: linuxAppRootFromResources(resources),
    resources,
    unpackedModules,
    executableName: packagingConfig.linux?.executableName,
  })
}

console.log(`verified ${requiredPackages.length} packaged runtime packages in ${resources}`)
