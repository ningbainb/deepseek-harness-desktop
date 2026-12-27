const { cp, lstat, mkdir, readFile, readdir, realpath, rm, rmdir, stat, writeFile } = require('node:fs/promises')
const { createHash } = require('node:crypto')
const { createReadStream } = require('node:fs')
const { createRequire } = require('node:module')
const { dirname, extname, isAbsolute, join, relative, resolve, sep } = require('node:path')
const { isDeepStrictEqual } = require('node:util')

const sharp = require('sharp')
const { windowsPayloadPlan, iconParser } = require('./windows-payload-plan.cjs')
const { writeWindowsUpdateConfiguration } = require('./packaged-update-config.cjs')
const { removeBundledClientKeys, verifyPrivateReleaseFiles } = require('./packaged-credential-hygiene.cjs')

// electron-builder cannot always disambiguate pnpm packages that have several
// peer-dependency snapshots. These are required by the DSH boot graph, so copy
// the app's explicitly pinned instance only when the collector omitted it.
const REQUIRED_PACKAGED_PEERS = Object.freeze([
  '@deepseek-ai/dsh-error',
  '@deepseek-ai/dsh-atomic-write',
  '@deepseek-ai/dsh-attachment',
  '@deepseek-ai/dsh-brand',
  '@deepseek-ai/dsh-host-directory-picker',
  '@deepseek-ai/dsh-host-webserver',
  '@deepseek-ai/dsh-sandbox-policy',
  '@deepseek-ai/dsh-settings',
  '@deepseek-ai/dsh-timeout',
  '@deepseek-ai/dsh-typert-protocol',
  '@deepseek-ai/dsh-user-approval',
  '@deepseek-ai/dsh-workspace',
])

// electron-builder's npm fallback can omit transitive optional dependencies
// from a pnpm install even when the active platform package is present in the
// store. Runtime loaders resolve these native bindings during startup, so
// recover only the binding for the artifact's exact platform and architecture.
function canvasBindings(nativePackage) {
  const resolveFrom = '@ningbainb/dsh-doc-ingest'
  return [
    Object.freeze({ packageName: '@napi-rs/canvas', resolveFrom }),
    Object.freeze({ packageName: nativePackage, resolveFrom, via: '@napi-rs/canvas' }),
  ]
}

const REQUIRED_PACKAGED_NATIVE_BINDINGS = Object.freeze({
  'darwin-arm64': Object.freeze([
    Object.freeze({
      packageName: '@img/sharp-darwin-arm64',
      resolveFrom: 'sharp',
      sourceFromEntry: Object.freeze(['..', '..', '@img', 'sharp-darwin-arm64']),
    }),
    Object.freeze({
      packageName: '@img/sharp-libvips-darwin-arm64',
      resolveFrom: 'sharp',
      sourceFromEntry: Object.freeze(['..', '..', '@img', 'sharp-libvips-darwin-arm64']),
    }),
    Object.freeze({
      packageName: '@koromix/koffi-darwin-arm64',
      resolveFrom: 'koffi',
    }),
    Object.freeze({
      packageName: '@vscode/ripgrep-darwin-arm64',
      resolveFrom: '@deepseek-ai/dsh',
    }),
    Object.freeze({
      packageName: 'lightningcss-darwin-arm64',
      resolveFrom: '@linxin666/dsh-client-ui-skin-center',
    }),
    Object.freeze({
      packageName: 'node-addon-require-builtin-darwin-arm64',
      resolveFrom: '@deepseek-ai/dsh',
    }),
    ...canvasBindings('@napi-rs/canvas-darwin-arm64'),
  ]),
  'win32-x64': Object.freeze([
    Object.freeze({
      packageName: '@img/sharp-win32-x64',
      resolveFrom: 'sharp',
      sourceFromEntry: Object.freeze(['..', '..', '@img', 'sharp-win32-x64']),
    }),
    Object.freeze({
      packageName: '@koromix/koffi-win32-x64',
      resolveFrom: 'koffi',
    }),
    Object.freeze({
      packageName: '@vscode/ripgrep-win32-x64',
      resolveFrom: '@deepseek-ai/dsh',
    }),
    Object.freeze({
      packageName: 'lightningcss-win32-x64-msvc',
      resolveFrom: '@linxin666/dsh-client-ui-skin-center',
    }),
    Object.freeze({
      packageName: 'node-addon-require-builtin-win32-x64-msvc',
      resolveFrom: '@deepseek-ai/dsh',
    }),
    ...canvasBindings('@napi-rs/canvas-win32-x64-msvc'),
  ]),
  'linux-x64': Object.freeze([
    Object.freeze({
      packageName: '@img/sharp-linux-x64',
      resolveFrom: 'sharp',
      sourceFromEntry: Object.freeze(['..', '..', '@img', 'sharp-linux-x64']),
    }),
    Object.freeze({
      packageName: '@img/sharp-libvips-linux-x64',
      resolveFrom: 'sharp',
      sourceFromEntry: Object.freeze(['..', '..', '@img', 'sharp-libvips-linux-x64']),
    }),
    Object.freeze({
      packageName: '@koromix/koffi-linux-x64',
      resolveFrom: 'koffi',
    }),
    Object.freeze({
      packageName: '@vscode/ripgrep-linux-x64',
      resolveFrom: '@deepseek-ai/dsh',
    }),
    Object.freeze({
      packageName: 'lightningcss-linux-x64-gnu',
      resolveFrom: '@linxin666/dsh-client-ui-skin-center',
    }),
    Object.freeze({
      packageName: 'node-addon-require-builtin-linux-x64-gnu',
      resolveFrom: '@deepseek-ai/dsh',
    }),
    Object.freeze({
      packageName: '@deepseek-ai/node-addon-system-linux-x64',
      resolveFrom: '@deepseek-ai/node-addon-system',
    }),
    ...canvasBindings('@napi-rs/canvas-linux-x64-gnu'),
  ]),
})

const SOURCE_ROOTS = new Map([
  ['@anthropic-ai/sdk', ['src']],
  ['@mistralai/mistralai', ['packages', 'src']],
  ['@xterm/xterm', ['src']],
  ['ajv', ['lib']],
  ['openai', ['src']],
  ['zod', ['src']],
])

// Reviewed published TypeScript trees whose Windows runtime entry points
// resolve to compiled files. Official SDK source exports stay available.
const WINDOWS_COMPILED_SOURCE_PACKAGES = new Set([
  '@braintree/sanitize-url',
  '@browserbasehq/sdk',
  '@tencent-connect/qqbot-nodejs',
  'khroma',
  'rxjs',
])

const DEVELOPMENT_DIRECTORIES = new Set([
  '__tests__',
  'coverage',
  'demo',
  'demos',
  'example',
  'examples',
  'test',
  'tests',
])

const FIRST_PARTY_SOURCE_DIRECTORIES = new Set([
  'artwork',
  'docs',
  'src',
])

const FIRST_PARTY_BUILD_FILES = /^(?:tsconfig(?:\.[^.]+)?\.json|tsdown\.config\.[cm]?[jt]s|vitest\.config\.[cm]?[jt]s)$/u
const PUBLISHED_DOCUMENTATION_FILES = /^(?:readme(?:\.[^.]+)?|changelog|changes|history|contributing|security|code_of_conduct)(?:\.(?:md|markdown|txt|rst|adoc|html|ya?ml))?$/iu
const RETIRED_SKIN_CARRIER_ASSETS = ['@linxin666', 'dsh-skins', 'skins']
const SKIN_CENTER_ROOT = ['@linxin666', 'dsh-client-ui-skin-center', 'skins']
const BUNDLED_SKIN_ASSETS_ROOT = join(__dirname, '..', 'build', 'skin-center-v2-assets')
const BUNDLED_SKIN_ASSETS_MANIFEST = join(__dirname, '..', 'build', 'skin-center-v2-assets.sha256.json')
const SKIN_PREVIEW_BOUNDS = Object.freeze({ width: 1440, height: 900 })
const OFFICE_NATIVE_WINDOWS = '@deepseek-ai/libreoffice-kit-win32-x64'
const OFFICE_WASM = '@deepseek-ai/libreoffice-kit-wasm'
const NBFAST_PACKAGE = '@ningbainb/nbfast'
const AST_NAPI = '@ast-grep/napi'
const AST_NAPI_VERSION = '0.51.3'
const AST_WINDOWS_BINDING = '@ast-grep/napi-win32-x64-msvc'
const AST_SETUP = '@ast-grep/setup-lang'
const AST_SETUP_VERSION = '0.0.6'
const AST_WINDOWS_BINARY = 'ast-grep-napi.win32-x64-msvc.node'
const AST_WINDOWS_PARSER = 'prebuilds/prebuild-Windows-X64/parser.so'
const AST_GRAMMARS = Object.freeze({ c: '0.0.6', cpp: '0.0.6', csharp: '0.0.6', go: '0.0.6',
  java: '0.0.7', json: '0.0.7', python: '0.0.6', rust: '0.0.7' })

const DEFAULT_PACKING_TARGET = Object.freeze({ platform: 'win32', arch: 'x64' })
const WINDOWS_CUA_LOG = '@deepseek-ai/dsh-cua-windows/native/bin/win-x64/dsh-cua-windows.log'
const ELECTRON_BUILDER_ARCH_NAMES = Object.freeze({
  0: 'ia32',
  1: 'x64',
  2: 'armv7l',
  3: 'arm64',
  4: 'universal',
})

function splitPackagePath(relativePath) {
  const parts = relativePath.split(/[\\/]/u)
  if (parts[0]?.startsWith('@')) {
    return { packageName: `${parts[0]}/${parts[1]}`, packageParts: parts.slice(2) }
  }
  return { packageName: parts[0], packageParts: parts.slice(1) }
}

function normalizePackingTarget(target = DEFAULT_PACKING_TARGET) {
  const platform = typeof target?.platform === 'string' && target.platform.length > 0
    ? target.platform
    : DEFAULT_PACKING_TARGET.platform
  const arch = typeof target?.arch === 'string' && target.arch.length > 0
    ? target.arch
    : DEFAULT_PACKING_TARGET.arch
  return { platform, arch }
}

function packingTargetFromContext(context = {}) {
  const rawArch = context.arch
  const arch = typeof rawArch === 'string'
    ? rawArch
    : (ELECTRON_BUILDER_ARCH_NAMES[rawArch] ?? DEFAULT_PACKING_TARGET.arch)
  return normalizePackingTarget({
    platform: context.electronPlatformName,
    arch,
  })
}

function packagedNodeModulesRoot(context = {}) {
  const appOutDir = context.appOutDir
  const platform = context.electronPlatformName
  if (platform === 'darwin' || platform === 'mas') {
    const productFilename = context.packager?.appInfo?.productFilename
      || 'DeepSeek Harness Desktop'
    return join(
      appOutDir,
      `${productFilename}.app`,
      'Contents',
      'Resources',
      'app.asar.unpacked',
      'node_modules',
    )
  }
  return join(appOutDir, 'resources', 'app.asar.unpacked', 'node_modules')
}

function isForeignNodePtyBinary(packagePath, { platform, arch }) {
  // Keep the historical Windows x64 rule byte-for-byte: only darwin-* and
  // win32-arm64 prebuilds plus the win10-arm64 ConPTY tree are foreign.
  if (platform === 'win32' && arch === 'x64') {
    if (/^prebuilds\/(?:darwin-|win32-arm64)/u.test(packagePath)) return true
    if (/^third_party\/conpty\/[^/]+\/win10-arm64\//u.test(packagePath)) return true
    return false
  }
  const prebuild = /^prebuilds\/([^/]+)\//u.exec(packagePath)
  if (prebuild) return prebuild[1] !== `${platform}-${arch}`
  if (/^third_party\/conpty\//u.test(packagePath)) return platform !== 'win32'
  return false
}

function nodePtyPackagePath(relativePath) {
  const normalized = relativePath.replaceAll('\\', '/')
  if (normalized.startsWith('node-pty/')) return normalized.slice('node-pty/'.length)
  const marker = '/node_modules/node-pty/'
  const markerIndex = normalized.lastIndexOf(marker)
  if (markerIndex === -1) return undefined
  return normalized.slice(markerIndex + marker.length)
}

function classifyPrunableFile(relativePath, target = DEFAULT_PACKING_TARGET) {
  const packingTarget = normalizePackingTarget(target)
  const normalized = relativePath.replaceAll('\\', '/')
  const { packageName, packageParts } = splitPackagePath(normalized)
  const fileName = packageParts.at(-1) ?? ''

  // The helper writes local diagnostics beside its executable during source runs.
  if (normalized === WINDOWS_CUA_LOG || normalized.endsWith('/node_modules/' + WINDOWS_CUA_LOG)) return 'cua-runtime-log'
  if (/\.d\.(?:ts|mts|cts)$/u.test(fileName)) return 'type-declaration'
  if (iconParser(normalized)) return undefined
  if (packageParts.some((part) => DEVELOPMENT_DIRECTORIES.has(part))) return 'development-material'
  // Keep LICENSE, LICENCE, COPYING, NOTICE and package manifests. General
  // package documentation is not read by the Runtime and creates hundreds of
  // extra small-file writes during every Windows in-place upgrade.
  if (PUBLISHED_DOCUMENTATION_FILES.test(fileName)) return 'package-documentation'

  // Workspace packages arrive through pnpm links, so electron-builder sees
  // files that npm's package `files` allowlist would omit. Runtime entry
  // points live in lib/; preview images and manifests deliberately remain.
  if (packageName.startsWith('@linxin666/') || packageName.startsWith('@ningbainb/')) {
    if (FIRST_PARTY_SOURCE_DIRECTORIES.has(packageParts[0])) return 'first-party-source'
    // Keep the private scene files only under the canonical adapter that serves them.
    if (packageName.endsWith('/dsh-release-plugin-adapter') && fileName === 'build-whale-island.mjs') return 'development-material'
    if (packageName === '@linxin666/dsh-release-plugin-adapter' && packageParts[0] === 'lib'
      && packageParts[1] === 'whale-island') return 'forwarded-island-resources'
    if (fileName.endsWith('.map')) return 'source-map'
    if (FIRST_PARTY_BUILD_FILES.test(fileName)) return 'development-material'
  }

  const sourceRoots = SOURCE_ROOTS.get(packageName) ?? []
  if (sourceRoots.includes(packageParts[0])) return 'published-source'
  if (packingTarget.platform === 'win32' && packageParts[0] === 'src'
    && WINDOWS_COMPILED_SOURCE_PACKAGES.has(packageName) && /\.[cm]?tsx?$/u.test(fileName)) {
    return 'published-source'
  }

  const nodePtyPath = nodePtyPackagePath(normalized)
  if (nodePtyPath !== undefined && isForeignNodePtyBinary(nodePtyPath, packingTarget)) {
    return 'foreign-native-binary'
  }

  if (packageName === 'pnpm') {
    const packagePath = packageParts.join('/')
    if (packageParts[0] === 'artifacts') return 'duplicate-runtime-artifact'
    if (packagePath === 'dist/vendor/fastlist-0.3.0-x86.exe') return 'foreign-native-binary'
  }

  return undefined
}

async function listFiles(root) {
  const pending = [root]
  const files = []
  while (pending.length > 0) {
    const directory = pending.pop()
    const entries = await readdir(directory, { withFileTypes: true })
    for (const entry of entries) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) pending.push(path)
      else if (entry.isFile()) files.push(path)
    }
  }
  return files
}

function constraintAllowsTarget(values, target) {
  if (!Array.isArray(values) || values.length === 0) return true
  const normalized = values
    .filter(value => typeof value === 'string')
    .map(value => value.trim().toLowerCase())
    .filter(Boolean)
  const wanted = String(target).trim().toLowerCase()
  if (normalized.includes(`!${wanted}`)) return false
  const positive = normalized.filter(value => !value.startsWith('!'))
  return positive.length === 0 || positive.includes(wanted)
}

function packageSupportsPlatform(manifest, { platform = 'win32', arch = 'x64' } = {}) {
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) return true
  return constraintAllowsTarget(manifest.os, platform)
    && constraintAllowsTarget(manifest.cpu, arch)
}

async function listTopLevelPackageDirectories(nodeModulesRoot) {
  const directories = []
  const entries = await readdir(nodeModulesRoot, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const entryPath = join(nodeModulesRoot, entry.name)
    if (!entry.name.startsWith('@')) {
      directories.push(entryPath)
      continue
    }
    for (const child of await readdir(entryPath, { withFileTypes: true })) {
      if (child.isDirectory()) directories.push(join(entryPath, child.name))
    }
  }
  return directories
}

async function pruneForeignPlatformPackages(nodeModulesRoot, report, target) {
  const packageDirectories = await listTopLevelPackageDirectories(nodeModulesRoot)
  for (const packageRoot of packageDirectories) {
    let manifest
    try {
      manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
    } catch (error) {
      if (error?.code === 'ENOENT' || error instanceof SyntaxError) continue
      throw error
    }
    if (packageSupportsPlatform(manifest, target)) continue
    const files = await listFiles(packageRoot)
    let removedBytes = 0
    for (const path of files) removedBytes += (await stat(path)).size
    await rm(packageRoot, { recursive: true, force: true })
    report.removedFiles += files.length
    report.removedBytes += removedBytes
    report.categories['foreign-platform-package'] = (
      report.categories['foreign-platform-package'] ?? 0
    ) + files.length
  }
}

async function pruneUnusedSidebarIconFamilies(nodeModulesRoot, files, report, target) {
  if (target.platform !== 'win32' || target.arch !== 'x64') return
  const iconRoot = join(nodeModulesRoot, 'react-icons')
  const iconManifestPath = join(iconRoot, 'package.json')
  if (!files.includes(iconManifestPath)) return
  const iconManifest = JSON.parse(await readFile(iconManifestPath, 'utf8'))
  if (iconManifest.name !== 'react-icons' || iconManifest.version !== '5.7.0') return

  // Sidebar 0.24.1 ships Simple Icons and Codicons in its client bundles and
  // exposes source that imports those same families. Retain both module formats
  // and keep the full catalog whenever another bundled package declares it.
  const sidebarPath = join(nodeModulesRoot, 'dsh-better-sidebar', 'package.json')
  const manifests = files.filter(path => /(?:^|\/node_modules\/)(?:@[^/]+\/)?[^/]+\/package\.json$/u
    .test(relative(nodeModulesRoot, path).replaceAll('\\', '/')))
  const consumers = []
  for (const path of manifests) {
    let manifest
    try { manifest = JSON.parse(await readFile(path, 'utf8')) } catch (error) {
      if (error.code === 'ENOENT') continue
      if (error instanceof SyntaxError) return
      throw error
    }
    if (!manifest || typeof manifest !== 'object') return
    const dependencies = ['dependencies', 'peerDependencies', 'optionalDependencies']
      .flatMap(field => Object.entries(manifest[field] ?? {}))
    if (dependencies.some(([name, spec]) => name === 'react-icons' || (typeof spec === 'string' && /^npm:react-icons(?:@|$)/u.test(spec)))) {
      consumers.push({ path, manifest })
    }
  }
  if (consumers.length !== 1 || consumers[0].path !== sidebarPath || consumers[0].manifest.name !== 'dsh-better-sidebar'
    || consumers[0].manifest.version !== '0.24.1') return

  const requiredFamilies = new Set(['lib', 'si', 'vsc'])
  for (const path of files) {
    const local = relative(dirname(sidebarPath), path).replaceAll('\\', '/')
    if (!/^(?:lib|src)\/.+\.[cm]?[jt]sx?$/u.test(local) || classifyPrunableFile(`dsh-better-sidebar/${local}`, target)) continue
    const source = await readFile(path, 'utf8')
    // A newly referenced or computed subpath in a local patch preserves the full package.
    if ([...source.matchAll(/react-icons\/([^/"'`\s]*)/gu)].some(([, family]) => !requiredFamilies.has(family))) return
  }

  const category = 'unused-sidebar-icon-family'
  for (const [entry, conditions] of Object.entries(iconManifest.exports ?? {})) {
    const family = /^\.\/([a-z][a-z0-9]*)$/u.exec(entry)?.[1]
    if (!family || requiredFamilies.has(family)
      || conditions?.require !== `./${family}/index.js` || conditions?.import !== `./${family}/index.mjs`) continue
    const directory = join(iconRoot, family)
    const info = await lstat(directory).catch(error => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (!info?.isDirectory() || info.isSymbolicLink()) continue
    for (const file of await readdir(directory, { withFileTypes: true })) {
      if (!file.isFile() || !['index.js', 'index.mjs', 'package.json'].includes(file.name)) continue
      const path = join(directory, file.name)
      const { size } = await lstat(path)
      await rm(path)
      report.removedBytes += size
      report.removedFiles += 1
      report.categories[category] = (report.categories[category] ?? 0) + 1
    }
    if ((await readdir(directory)).length === 0) await rmdir(directory)
  }
}

async function optimizePackagedSkinPreviews(nodeModulesRoot, report) {
  const catalogRoot = join(nodeModulesRoot, ...SKIN_CENTER_ROOT)
  let skins
  try {
    skins = await readdir(catalogRoot, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return
    throw error
  }
  for (const skin of skins) {
    if (!skin.isDirectory()) continue
    const skinRoot = join(catalogRoot, skin.name)
    let manifest
    try {
      manifest = JSON.parse(await readFile(join(skinRoot, 'skin.json'), 'utf8'))
    } catch (error) {
      if (error?.code === 'ENOENT' || error instanceof SyntaxError) continue
      throw error
    }
    const previews = new Set([manifest.preview?.light, manifest.preview?.dark].filter(
      value => typeof value === 'string' && value.length > 0,
    ))
    for (const preview of previews) {
      const previewPath = resolve(skinRoot, preview)
      const difference = relative(skinRoot, previewPath)
      if (
        difference.length === 0
        || difference.startsWith('..')
        || isAbsolute(difference)
        || extname(previewPath).toLowerCase() !== '.png'
      ) {
        continue
      }
      let source
      try {
        source = await readFile(previewPath)
      } catch (error) {
        if (error?.code === 'ENOENT') continue
        throw error
      }
      const metadata = await sharp(source).metadata()
      if (
        (metadata.width ?? 0) <= SKIN_PREVIEW_BOUNDS.width
        && (metadata.height ?? 0) <= SKIN_PREVIEW_BOUNDS.height
      ) {
        continue
      }
      const optimized = await sharp(source)
        .resize({ ...SKIN_PREVIEW_BOUNDS, fit: 'inside', withoutEnlargement: true })
        .png({ compressionLevel: 9, adaptiveFiltering: true, effort: 7 })
        .toBuffer()
      if (optimized.length >= source.length) continue
      await writeFile(previewPath, optimized)
      report.optimizedFiles += 1
      report.optimizedBytes += source.length - optimized.length
      report.optimizations['skin-preview'] = (report.optimizations['skin-preview'] ?? 0) + 1
    }
  }
}

async function pruneRetiredSkinCarrierAssets(nodeModulesRoot, report) {
  // dsh-skins 0.2.5 remains as a compatibility carrier whose only runtime
  // role is to depend on Skin Center v2. Skin Center owns the live catalog;
  // the carrier's nested legacy skin tree is neither loaded nor needed in a
  // Desktop profile, and duplicates every shipped asset in the package.
  const assetRoot = join(nodeModulesRoot, ...RETIRED_SKIN_CARRIER_ASSETS)
  let files
  try {
    files = await listFiles(assetRoot)
  } catch (error) {
    if (error?.code === 'ENOENT') return
    throw error
  }

  let removedBytes = 0
  for (const path of files) removedBytes += (await stat(path)).size
  await rm(assetRoot, { recursive: true, force: true })
  report.removedFiles += files.length
  report.removedBytes += removedBytes
  report.categories['retired-skin-assets'] = (report.categories['retired-skin-assets'] ?? 0) + files.length
}

async function windowsOfficeGraph(nodeModulesRoot) {
  const root = await realpath(nodeModulesRoot)
  async function packagedPath(path) {
    const physical = await realpath(path)
    const local = relative(root, physical)
    if (!local || local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local)) {
      throw new Error(`Windows Office dependency escaped the packaged Runtime: ${path}`)
    }
    return physical
  }

  const dsh = createRequire(await packagedPath(join(root, '@deepseek-ai', 'dsh', 'package.json')))
  const officeManifest = await packagedPath(dsh.resolve('@deepseek-ai/dsh-office-kit/package.json'))
  const officePackage = JSON.parse(await readFile(officeManifest, 'utf8'))
  const dshOffice = createRequire(officeManifest)
  const kitManifest = await packagedPath(dshOffice.resolve('@deepseek-ai/libreoffice-kit/package.json'))
  const kit = createRequire(kitManifest)
  const kitPackage = JSON.parse(await readFile(kitManifest, 'utf8'))
  const nativePackagePath = await packagedPath(kit.resolve(`${OFFICE_NATIVE_WINDOWS}/package.json`))
  const nativePackage = JSON.parse(await readFile(nativePackagePath, 'utf8'))
  const engineManifest = await packagedPath(kit.resolve(`${OFFICE_NATIVE_WINDOWS}/prebuilds.json`))
  const { schemaVersion, version, platform, status, engine, files } = JSON.parse(await readFile(engineManifest, 'utf8'))
  const engineRoot = dirname(engineManifest)
  const executable = 'bin/dsoffice.exe'
  // The JS kit and its native engine ship independently. Check each edge
  // against its owner's exact pin. Older kits without a parent pin were lockstep.
  const expectedKit = officePackage.dependencies?.['@deepseek-ai/libreoffice-kit'] ?? version
  if (officePackage.name !== '@deepseek-ai/dsh-office-kit' || kitPackage.name !== '@deepseek-ai/libreoffice-kit'
    || typeof expectedKit !== 'string' || kitPackage.version !== expectedKit
    || schemaVersion !== 1 || typeof version !== 'string' || version !== kitPackage.optionalDependencies?.[OFFICE_NATIVE_WINDOWS]
    || nativePackage.name !== OFFICE_NATIVE_WINDOWS || nativePackage.version !== version
    || engineRoot !== dirname(nativePackagePath) || platform !== 'win32-x64' || status !== 'built'
    || engine?.kind !== 'native' || engine.executable !== executable
    || engine.programDirectory !== 'program/program' || !/^[a-f0-9]{64}$/u.test(files?.[executable])) {
    throw new Error('Invalid Windows Office native engine manifest')
  }
  const engineBinary = await packagedPath(join(engineRoot, executable))
  await packagedPath(join(engineRoot, engine.programDirectory, 'bootstrap.ini'))
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(engineBinary)) hash.update(chunk)
  if (hash.digest('hex') !== files[executable]) throw new Error('Windows Office native executable integrity mismatch')

  return { kit, packagedPath, optionalWasm: kitPackage.optionalDependencies?.[OFFICE_WASM] === version }
}

async function pruneWindowsOfficeFallback(nodeModulesRoot, report, target) {
  if (target.platform !== 'win32' || target.arch !== 'x64') return
  const wasmRoot = join(nodeModulesRoot, ...OFFICE_WASM.split('/'))
  let metadata
  try { metadata = await lstat(wasmRoot) } catch (error) {
    if (error?.code === 'ENOENT') return
    throw error
  }
  if (!metadata.isDirectory()) throw new Error('Windows Office WASM staging path must be a regular directory')

  // The packaged official kit selects the native Windows engine by default.
  // Verify the actual dependency chain and native executable before omitting
  // the secondary engine. Never remove anything outside the staging tree.
  const { kit, packagedPath, optionalWasm } = await windowsOfficeGraph(nodeModulesRoot)
  if (!optionalWasm || await packagedPath(wasmRoot) !== dirname(await packagedPath(kit.resolve(`${OFFICE_WASM}/prebuilds.json`)))) {
    throw new Error('Windows Office WASM staging path does not match the optional SDK engine')
  }
  const files = await listFiles(wasmRoot)
  for (const path of files) report.removedBytes += (await stat(path)).size
  await rm(wasmRoot, { recursive: true, force: true })
  report.removedFiles += files.length
  report.categories['duplicate-office-engine'] = files.length
}

async function verifyWindowsOfficePayload(nodeModulesRoot) {
  const { kit } = await windowsOfficeGraph(nodeModulesRoot)
  try { kit.resolve(`${OFFICE_WASM}/prebuilds.json`) } catch (error) {
    if (error?.code === 'MODULE_NOT_FOUND') return
    throw error
  }
  throw new Error('packaged Windows Runtime retains the secondary Office WASM engine')
}

// These grammar releases use setup-lang's platform-specific parser.so at runtime.
// parser.c is used only during installation when no prebuild is available.
async function windowsAstGrammarBuildFiles(nodeModulesRoot, target) {
  const files = new Map()
  if (target.platform !== 'win32' || target.arch !== 'x64') return files
  for (const [language, version] of Object.entries(AST_GRAMMARS)) {
    const name = '@ast-grep/lang-' + language
    const root = join(nodeModulesRoot, name)
    try {
      const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
      if (manifest.name !== name || manifest.version !== version) continue
      const native = await lstat(join(root, AST_WINDOWS_PARSER))
      if (!native.isFile() || !native.size) continue
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) continue
      throw error
    }
    files.set(join(root, 'src', 'parser.c'), 'ast-grammar-build-input')
    for (const platform of ['Linux-X64', 'Linux-ARM64', 'macOS-X64', 'macOS-ARM64']) {
      files.set(join(root, 'prebuilds', 'prebuild-' + platform, 'parser.so'), 'foreign-native-binary')
    }
  }
  return files
}

async function prunePackagedRuntime(nodeModulesRoot, target = { platform: 'win32', arch: 'x64' }) {
  const report = {
    removedBytes: 0,
    removedFiles: 0,
    categories: {},
    optimizedBytes: 0,
    optimizedFiles: 0,
    optimizations: {},
  }

  // pnpm retains optional binaries for every published platform. A Windows
  // x64 artifact cannot execute those packages, so remove their complete
  // directories before inspecting individual runtime files.
  await pruneForeignPlatformPackages(nodeModulesRoot, report, target)
  await pruneWindowsOfficeFallback(nodeModulesRoot, report, normalizePackingTarget(target))
  const files = await listFiles(nodeModulesRoot)
  const variants = await windowsPayloadPlan(nodeModulesRoot, files, normalizePackingTarget(target))
  const grammarBuildFiles = await windowsAstGrammarBuildFiles(nodeModulesRoot, normalizePackingTarget(target))

  for (const path of files) {
    const relativePath = relative(nodeModulesRoot, path)
    const category = variants.get(path) ?? grammarBuildFiles.get(path) ?? classifyPrunableFile(relativePath, target)
    if (category === undefined) continue
    const metadata = await stat(path)
    await rm(path, { force: true })
    report.removedBytes += metadata.size
    report.removedFiles += 1
    report.categories[category] = (report.categories[category] ?? 0) + 1
  }

  await pruneUnusedSidebarIconFamilies(nodeModulesRoot, files, report, normalizePackingTarget(target))
  await pruneRetiredSkinCarrierAssets(nodeModulesRoot, report)
  await optimizePackagedSkinPreviews(nodeModulesRoot, report)
  if (normalizePackingTarget(target).platform === 'win32') {
    report.removedEmptyDirectories = await pruneEmptyMaterialDirectories(nodeModulesRoot, target)
  }

  return report
}

/** Remove only empty material trees; never follow links or delete their files. */
async function pruneEmptyMaterialDirectories(nodeModulesRoot, target = DEFAULT_PACKING_TARGET, removeDirectory = rmdir) {
  const packingTarget = normalizePackingTarget(target)
  if (packingTarget.platform !== 'win32') return []
  const root = resolve(nodeModulesRoot)
  if (dirname(root) === root) return []

  async function plainDirectoryChain(directory) {
    let current = resolve(directory)
    while (true) {
      const metadata = await lstat(current).catch(error => {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined
        throw error
      })
      if (!metadata?.isDirectory() || metadata.isSymbolicLink()) return false
      const parent = dirname(current)
      if (parent === current) return true
      current = parent
    }
  }

  if (!await plainDirectoryChain(root)) return []
  const removed = []
  const materialCategories = new Set([
    'development-material', 'published-source', 'first-party-source',
    'foreign-native-binary', 'duplicate-runtime-artifact',
  ])
  async function visit(directory) {
    const metadata = await lstat(directory).catch(error => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined
      throw error
    })
    if (!metadata?.isDirectory() || metadata.isSymbolicLink()) return
    const entries = await readdir(directory, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.isSymbolicLink()) await visit(join(directory, entry.name))
    }
    if (directory === root) return
    const relativePath = relative(root, directory)
    const category = classifyPrunableFile(join(relativePath, '__dsh_empty_directory__'), packingTarget)
    if (!materialCategories.has(category)) return
    // Check the whole chain again before writing: a plain leaf may sit below
    // a junction at resources, app.asar.unpacked or a package directory.
    if (!await plainDirectoryChain(directory)) return
    try {
      // Atomic nonrecursive removal preserves any file that arrived after
      // traversal. There is deliberately no recursive deletion fallback.
      await removeDirectory(directory)
      removed.push(relativePath)
    } catch (error) {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error
    }
  }
  await visit(root)
  return removed
}

/** Align the nested Windows carrier with the Desktop's explicit supported locales. */
async function pruneNestedElectronLocales(nodeModulesRoot, report, target, languages) {
  if (target?.platform !== 'win32' || !Array.isArray(languages) || languages.length === 0) return
  if (!languages.every(language => typeof language === 'string' && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*$/u.test(language))) return
  const keep = new Set(['en-US', ...languages])
  const root = join(nodeModulesRoot, 'electron', 'dist', 'locales')
  let entries
  try {
    // Check the entire ancestor chain: an ordinary node_modules directory can
    // still live below a junction at resources or app.asar.unpacked.
    const directories = []
    for (let directory = resolve(root); ; directory = dirname(directory)) {
      directories.push(directory)
      if (dirname(directory) === directory) break
    }
    for (const directory of directories.reverse()) {
      const metadata = await lstat(directory)
      if (!metadata.isDirectory() || metadata.isSymbolicLink()) return
    }
    entries = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return
    throw error
  }
  // If a configured locale or the Chromium fallback is absent, retain the
  // complete carrier. Never turn a configuration mismatch into missing data.
  const present = new Set(entries.filter(entry => entry.isFile()).map(entry => entry.name))
  if ([...keep].some(language => !present.has(`${language}.pak`))) return
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const match = /^([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*)\.pak$/u.exec(entry.name)
    if (!match || keep.has(match[1])) continue
    const path = join(root, entry.name)
    const metadata = await lstat(path)
    if (!metadata.isFile() || metadata.isSymbolicLink()) continue
    await rm(path)
    report.removedFiles += 1
    report.removedBytes += metadata.size
    report.categories['unused-electron-locale'] = (report.categories['unused-electron-locale'] ?? 0) + 1
  }
}

async function restoreRequiredPackagedPeers(nodeModulesRoot) {
  const restored = []
  for (const packageName of REQUIRED_PACKAGED_PEERS) {
    const target = join(nodeModulesRoot, ...packageName.split('/'))
    try {
      await stat(target)
      continue
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    const source = dirname(require.resolve(`${packageName}/package.json`))
    await mkdir(dirname(target), { recursive: true })
    await cp(source, target, { recursive: true, force: false, errorOnExist: true })
    restored.push(packageName)
  }

  // electron-builder can omit ssh2 even when the Desktop manifest pins it.
  // Restore its production dependency closure from the exact installed pnpm
  // snapshot; copying ssh2 alone would leave password and key authentication
  // broken in an installed app outside the source worktree.
  const visited = new Set()
  async function restoreSshDependency(packageName, resolveFrom) {
    if (visited.has(packageName)) return
    visited.add(packageName)
    const manifestPath = require.resolve(`${packageName}/package.json`, {
      paths: [resolveFrom],
    })
    const source = dirname(manifestPath)
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    if (manifest.name !== packageName) throw new Error(`SSH dependency name mismatch: ${packageName}`)
    const target = join(nodeModulesRoot, ...packageName.split('/'))
    try {
      await stat(target)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      await mkdir(dirname(target), { recursive: true })
      await cp(source, target, { recursive: true, force: false, errorOnExist: true })
      restored.push(packageName)
    }
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      await restoreSshDependency(dependency, source)
    }
  }
  await restoreSshDependency('ssh2', __dirname)
  return restored
}

async function restoreRequiredNativeBindings(nodeModulesRoot, target = DEFAULT_PACKING_TARGET) {
  const normalizedTarget = normalizePackingTarget(target)
  const bindings = REQUIRED_PACKAGED_NATIVE_BINDINGS[
    `${normalizedTarget.platform}-${normalizedTarget.arch}`
  ] ?? []
  const restored = []
  for (const { packageName, resolveFrom, sourceFromEntry, via } of bindings) {
    const targetPath = join(nodeModulesRoot, ...packageName.split('/'))
    try {
      await stat(targetPath)
      continue
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    let resolutionAnchor
    try {
      resolutionAnchor = require.resolve(resolveFrom)
    } catch (error) {
      if (error?.code !== 'MODULE_NOT_FOUND' && error?.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error
      resolutionAnchor = require.resolve(`${resolveFrom}/package.json`)
    }
    if (via) resolutionAnchor = createRequire(resolutionAnchor).resolve(`${via}/package.json`)
    const source = Array.isArray(sourceFromEntry)
      ? resolve(dirname(resolutionAnchor), ...sourceFromEntry)
      : dirname(require.resolve(`${packageName}/package.json`, {
          paths: [dirname(resolutionAnchor)],
        }))
    const physicalSource = await realpath(source)
    await stat(join(physicalSource, 'package.json'))
    await mkdir(dirname(targetPath), { recursive: true })
    await cp(physicalSource, targetPath, {
      recursive: true,
      force: false,
      errorOnExist: true,
    })
    restored.push(packageName)
  }
  return restored
}

async function windowsAstClosure(nbfastManifest, packagedRoot) {
  const nbfast = createRequire(nbfastManifest)
  const packages = new Map()
  async function checkedPackage(parent, name, version, runtimeFiles) {
    const manifestPath = parent.resolve(`${name}/package.json`)
    if (packagedRoot) {
      const local = relative(packagedRoot, await realpath(manifestPath))
      if (!local || local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local)) {
        throw new Error(`Windows AST dependency escaped the packaged Runtime: ${name}`)
      }
    }
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    if (manifest.name !== name || manifest.version !== version) throw new Error(`Windows AST dependency mismatch: ${name}@${version}`)
    const root = dirname(manifestPath)
    for (const file of runtimeFiles) {
      const info = await lstat(join(root, file))
      if (!info.isFile() || info.size === 0) throw new Error(`Windows AST dependency has invalid runtime file: ${name}/${file}`)
    }
    const entry = { root, manifest, require: createRequire(manifestPath), runtimeFiles }
    const previous = packages.get(name)
    if (previous && previous.root !== root) throw new Error(`Windows AST dependency resolved to multiple copies: ${name}`)
    packages.set(name, entry)
    return entry
  }

  const napi = await checkedPackage(nbfast, AST_NAPI, AST_NAPI_VERSION, ['index.js'])
  if (napi.manifest.optionalDependencies?.[AST_WINDOWS_BINDING] !== AST_NAPI_VERSION) {
    throw new Error('Windows AST binding is not pinned by the installed ast-grep loader')
  }
  await checkedPackage(napi.require, AST_WINDOWS_BINDING, AST_NAPI_VERSION, [AST_WINDOWS_BINARY])
  for (const [language, version] of Object.entries(AST_GRAMMARS)) {
    const grammar = await checkedPackage(nbfast, `@ast-grep/lang-${language}`, version, ['index.js', AST_WINDOWS_PARSER])
    if (!isDeepStrictEqual(grammar.manifest.dependencies, { [AST_SETUP]: AST_SETUP_VERSION })) {
      throw new Error(`Windows AST grammar dependencies changed: ${language}`)
    }
    await checkedPackage(grammar.require, AST_SETUP, AST_SETUP_VERSION, ['index.js'])
  }
  return packages
}

// nbfast keeps ast-grep optional so platform-independent fallbacks remain
// usable. Restore the audited Windows closure from nbfast's installed snapshot
// when electron-builder omits it, retaining only runtime files and licenses.
async function restoreWindowsAstPayload(nodeModulesRoot, target = DEFAULT_PACKING_TARGET) {
  const { platform, arch } = normalizePackingTarget(target)
  if (platform !== 'win32' || arch !== 'x64') return []
  const nbfast = join(__dirname, '..', '..', '..', 'packages', 'nbfast', 'package.json')
  const sourceManifest = JSON.parse(await readFile(nbfast, 'utf8'))
  if (sourceManifest.name !== NBFAST_PACKAGE || !isDeepStrictEqual(sourceManifest.optionalDependencies, {
    [AST_NAPI]: AST_NAPI_VERSION,
    ...Object.fromEntries(Object.entries(AST_GRAMMARS).map(([name, version]) => [`@ast-grep/lang-${name}`, version])),
  })) throw new Error('The Windows AST recovery list does not match nbfast optional dependencies')
  const packages = await windowsAstClosure(nbfast)
  const root = resolve(nodeModulesRoot)
  if (relative(root, await realpath(root)) !== '') throw new Error('Windows AST staging root must be physical')
  const scope = join(root, '@ast-grep')
  await mkdir(scope, { recursive: true })
  if (!(await lstat(scope)).isDirectory()) throw new Error('Windows AST staging scope must be a physical directory')

  const restored = []
  for (const [name, { root: source, runtimeFiles }] of packages) {
    const destination = join(root, name)
    try {
      if (!(await lstat(destination)).isDirectory()) throw new Error(`Windows AST staging package must be physical: ${name}`)
      continue
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    const keep = ['package.json', ...runtimeFiles, ...(await readdir(source)).filter(file => /^licen[cs]e(?:\.|$)/iu.test(file))]
    await cp(source, destination, {
      recursive: true,
      force: false,
      errorOnExist: true,
      filter(path) {
        const local = relative(source, path).replaceAll('\\', '/')
        return local === '' || keep.some(file => local === file || file.startsWith(local + '/'))
      },
    })
    restored.push(name)
  }
  return restored
}

async function verifyWindowsAstPayload(nodeModulesRoot) {
  const root = await realpath(nodeModulesRoot)
  const nbfast = join(root, NBFAST_PACKAGE, 'package.json')
  const packages = await windowsAstClosure(nbfast, root)
  if (process.platform === 'win32' && process.arch === 'x64') {
    const napi = packages.get(AST_NAPI)
    const api = napi.require(join(napi.root, 'index.js'))
    const builtIn = api.parse('TypeScript', 'export const score: number = 1').root()
    if (builtIn.kind() !== 'program' || builtIn.findAll({ rule: { kind: 'lexical_declaration' } }).length !== 1) {
      throw new Error('Packaged Windows AST failed the built-in TypeScript parser probe')
    }
    const registrations = {}
    for (const language of Object.keys(AST_GRAMMARS)) {
      const grammar = packages.get(`@ast-grep/lang-${language}`)
      const registration = grammar.require(join(grammar.root, 'index.js'))
      const libraryPath = await realpath(registration.libraryPath)
      if (relative(join(grammar.root, AST_WINDOWS_PARSER), libraryPath) !== '') {
        throw new Error(`Packaged Windows AST selected an unexpected parser: ${language}`)
      }
      registrations[language] = { ...registration, libraryPath }
    }
    api.registerDynamicLanguage(registrations)
    const probes = {
      c: ['int count = 1;', 'translation_unit'], cpp: ['int count = 1;', 'translation_unit'],
      csharp: ['class Count {}', 'compilation_unit'], go: ['package count', 'source_file'],
      java: ['class Count {}', 'program'], json: ['{"count":1}', 'document'],
      python: ['count = 1', 'module'], rust: ['const COUNT: i32 = 1;', 'source_file'],
    }
    for (const [language, [code, kind]] of Object.entries(probes)) {
      const result = api.parse(language, code).root()
      if (result.kind() !== kind || result.findAll({ rule: { kind: 'ERROR' } }).length !== 0) {
        throw new Error(`Packaged Windows AST failed the ${language} parser probe`)
      }
    }
  }
  return [...packages.keys()]
}

function auditedPreviousSkinHashes(entry) {
  const hashPattern = /^[a-f0-9]{64}$/u
  if (entry.previousSha256s !== undefined && !Array.isArray(entry.previousSha256s)) {
    throw new Error('bundled Skin Center asset refresh audit is invalid')
  }
  const hashes = [entry.previousSha256, ...(entry.previousSha256s ?? [])]
  if (hashes.some(hash => typeof hash !== 'string' || !hashPattern.test(hash) || hash === entry.sha256)) {
    throw new Error('bundled Skin Center asset refresh audit is invalid')
  }
  return new Set(hashes)
}

async function refreshAuditedSkinAsset(assetsRoot, skinRoot, entry) {
  const hashPattern = /^[a-f0-9]{64}$/u
  const previousHashes = auditedPreviousSkinHashes(entry)
  if (typeof entry.path !== 'string' || !/^[a-z0-9-]+\/.+/u.test(entry.path)
    || entry.path.includes('..') || entry.path.includes('\\')
    || !hashPattern.test(entry.sha256)) {
    throw new Error('bundled Skin Center asset refresh audit is invalid')
  }
  const source = resolve(assetsRoot, entry.path)
  const bytes = await readFile(source)
  const digest = value => createHash('sha256').update(value).digest('hex')
  if (digest(bytes) !== entry.sha256) throw new Error(`bundled Skin Center asset hash mismatch: ${entry.path}`)
  const destination = resolve(skinRoot, entry.path)
  // Package roots may be pnpm links, but a skin must not redirect this refresh
  // outside its physical skin root or through a linked destination file.
  if (!(await lstat(skinRoot)).isDirectory()) throw new Error('bundled Skin Center refresh requires a directory skin root')
  const difference = relative(await realpath(skinRoot), await realpath(dirname(destination)))
  if (difference.startsWith('..') || isAbsolute(difference)) {
    throw new Error(`bundled Skin Center asset refresh escapes its skin root: ${entry.path}`)
  }
  let installed
  try {
    installed = await lstat(destination)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    await writeFile(destination, bytes, { flag: 'wx' })
    return true
  }
  if (!installed.isFile()) throw new Error(`refusing bundled Skin Center asset refresh of a non-regular file: ${entry.path}`)
  if (installed.nlink > 1) throw new Error(`refusing bundled Skin Center asset refresh of a hard-linked file: ${entry.path}`)
  const currentHash = digest(await readFile(destination))
  if (currentHash === entry.sha256) return false
  if (!previousHashes.has(currentHash)) {
    throw new Error(`refusing bundled Skin Center asset refresh of unrecognized content: ${entry.path} (${currentHash})`)
  }
  await writeFile(destination, bytes)
  return true
}

async function verifyBundledSkinAssets({
  assetsRoot = BUNDLED_SKIN_ASSETS_ROOT,
  manifestPath = BUNDLED_SKIN_ASSETS_MANIFEST,
} = {}, { validateEntry, sourceCandidates } = {}) {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  if (!Array.isArray(manifest.files)) throw new Error('bundled Skin Center asset manifest is invalid')
  const pending = []
  for (const entry of manifest.files) {
    if (typeof entry.path !== 'string' || typeof entry.sha256 !== 'string'
      || !/^[a-z0-9-]+\/.+/u.test(entry.path) || entry.path.includes('..') || entry.path.includes('\\')) {
      throw new Error('bundled Skin Center asset path is invalid')
    }
    validateEntry?.(entry)
    const path = resolve(assetsRoot, entry.path)
    const difference = relative(assetsRoot, path)
    if (difference.startsWith('..') || isAbsolute(difference)) throw new Error('bundled Skin Center asset escapes source root')
    const bytes = await readFile(path)
    const matchesHash = value => createHash('sha256').update(value).digest('hex') === entry.sha256
    if (matchesHash(bytes)) continue
    const canonical = sourceCandidates?.(bytes).find(matchesHash)
    if (!canonical) throw new Error(`bundled Skin Center asset hash mismatch: ${entry.path}`)
    pending.push({ path, canonical })
  }
  return { files: manifest.files, pending }
}

async function restoreBundledSkinAssets(nodeModulesRoot, {
  assetsRoot = BUNDLED_SKIN_ASSETS_ROOT,
  manifestPath = BUNDLED_SKIN_ASSETS_MANIFEST,
} = {}) {
  const packageRoot = join(nodeModulesRoot, '@linxin666', 'dsh-client-ui-skin-center')
  let packageManifest
  try {
    packageManifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
  if (packageManifest.version !== '0.4.4') {
    throw new Error(`Skin Center asset supplement requires version 0.4.4, found ${packageManifest.version}`)
  }
  const { files } = await verifyBundledSkinAssets({ assetsRoot, manifestPath }, {
    validateEntry(entry) {
      if (entry.previousSha256 !== undefined || entry.previousSha256s !== undefined) auditedPreviousSkinHashes(entry)
    },
  })
  const expectedFiles = files.map(entry => entry.path)
  const skinIds = new Set(expectedFiles.map(path => path.split('/')[0]))
  const actualFiles = (await listFiles(assetsRoot))
    .map(path => relative(assetsRoot, path).replaceAll('\\', '/')).sort()
  if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles.toSorted())) {
    throw new Error('bundled Skin Center asset inventory differs from its hash manifest')
  }
  const restored = []
  for (const skinId of [...skinIds].sort()) {
    const destination = join(packageRoot, 'skins', skinId)
    let exists = false
    try {
      await stat(destination)
      exists = true
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    if (exists) {
      let refreshed = false
      for (const entry of files) {
        if (entry.previousSha256 === undefined || entry.path.split('/')[0] !== skinId) continue
        if (await refreshAuditedSkinAsset(assetsRoot, join(packageRoot, 'skins'), entry)) refreshed = true
      }
      if (refreshed) restored.push(skinId)
      continue
    }
    await cp(join(assetsRoot, skinId), destination, {
      recursive: true, force: false, errorOnExist: true,
    })
    restored.push(skinId)
  }
  // The published catalog filters builtins through package.json's files list.
  // Keep that list in sync with the verified supplemental assets.
  const shippedFiles = new Set(packageManifest.files ?? [])
  const beforeCount = shippedFiles.size
  for (const skinId of skinIds) shippedFiles.add(`skins/${skinId}`)
  if (shippedFiles.size !== beforeCount) {
    packageManifest.files = [...shippedFiles]
    await writeFile(join(packageRoot, 'package.json'), `${JSON.stringify(packageManifest, null, 2)}\n`)
  }
  return restored
}

async function restoreAllBundledSkinAssets(nodeModulesRoot) {
  const roots = [
    nodeModulesRoot,
    join(nodeModulesRoot, '@ningbainb', 'dsh-web-ui-all', 'node_modules'),
    join(nodeModulesRoot, '@linxin666', 'dsh-skins', 'node_modules'),
  ]
  const restored = []
  for (const root of roots) restored.push(...await restoreBundledSkinAssets(root))
  return [...new Set(restored)].sort()
}

async function externalizeBrowserElectron(nodeModulesRoot, report) {
  const root = resolve(nodeModulesRoot)
  if (await realpath(root) !== root) throw new Error('Browser payload staging must not use linked directories')
  let removedBytes = 0
  let removedFiles = 0
  const measure = async path => {
    const info = await lstat(path)
    if (info.isSymbolicLink()) return
    if (info.isDirectory()) {
      for (const name of await readdir(path)) await measure(join(path, name))
    } else { removedBytes += info.size; removedFiles++ }
  }
  for (const relativePath of ['electron', 'dsh-builtin-browser/node_modules/electron']) {
    const target = resolve(root, relativePath)
    if (!target.startsWith(root + require('node:path').sep)) throw new Error('Browser payload staging escaped package root')
    let info
    try { info = await lstat(target) } catch (error) { if (error.code === 'ENOENT') continue; throw error }
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(target) !== target) throw new Error('Browser Electron staging directory is linked')
    await measure(target)
    await rm(target, { recursive: true })
  }
  report.externalBrowserRuntime = true
  report.externalBrowserRemovedBytes = (report.externalBrowserRemovedBytes ?? 0) + removedBytes
  report.externalBrowserRemovedFiles = (report.externalBrowserRemovedFiles ?? 0) + removedFiles
  report.removedBytes += removedBytes
  report.removedFiles += removedFiles
  report.categories['external-browser-electron'] = (report.categories['external-browser-electron'] ?? 0) + removedFiles
}

// Restore the original published bytes, never a modified upstream manifest.
// electron-builder removes an empty scripts object while collecting packages;
// the supported-runtime receipt deliberately still requires the NPM original.
async function restoreOfficialRuntimeManifest(nodeModulesRoot, {
  sourceRoot = dirname(require.resolve('@deepseek-ai/dsh/package.json')),
  evidence,
  stagingRoot = nodeModulesRoot,
} = {}) {
  evidence ??= JSON.parse(await readFile(join(__dirname, '..', 'runtime-support', 'known-good.json'), 'utf8'))
  const runtime = evidence.runtime
  if (runtime?.packageName !== '@deepseek-ai/dsh' || !runtime.version) {
    throw new Error('Official runtime source provenance identity is missing')
  }
  const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
  const source = {}
  for (const file of ['package.json', 'lib/bin.js']) {
    const expected = runtime.files?.[file]
    const bytes = await readFile(join(sourceRoot, file))
    if (!/^[a-f0-9]{64}$/u.test(expected ?? '') || sha256(bytes) !== expected) {
      throw new Error(`Official runtime source provenance hash mismatch: ${file}`)
    }
    source[file] = bytes
  }
  const officialManifest = JSON.parse(source['package.json'].toString('utf8'))
  if (officialManifest.name !== runtime.packageName || officialManifest.version !== runtime.version) {
    throw new Error('Official runtime source provenance identity mismatch')
  }
  const staging = resolve(stagingRoot)
  const targetRoot = resolve(nodeModulesRoot, '@deepseek-ai', 'dsh')
  async function requirePhysicalTarget(file) {
    const target = join(targetRoot, file)
    const inside = relative(staging, target)
    if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
      throw new Error('Packaged runtime target is outside physical staging')
    }
    // Inspect ancestors too: a physical file behind a junction is not staging.
    let cursor = target
    while (true) {
      const info = await lstat(cursor)
      if (info.isSymbolicLink() || (cursor === target && (!info.isFile() || info.nlink !== 1))) {
        throw new Error(`Packaged runtime target must be physical without links: ${cursor}`)
      }
      const parent = dirname(cursor)
      if (parent === cursor) break
      cursor = parent
    }
    return target
  }
  const manifestPath = await requirePhysicalTarget('package.json')
  const binPath = await requirePhysicalTarget('lib/bin.js')
  if (sha256(await readFile(binPath)) !== runtime.files['lib/bin.js']) {
    throw new Error('Packaged runtime target executable hash mismatch: lib/bin.js')
  }
  const targetBytes = await readFile(manifestPath)
  if (targetBytes.equals(source['package.json'])) return false
  const targetManifest = JSON.parse(targetBytes.toString('utf8'))
  const normalizedManifest = { ...officialManifest }
  if (!isDeepStrictEqual(officialManifest.scripts, {})) {
    throw new Error('Official runtime source does not have the expected empty scripts object')
  }
  delete normalizedManifest.scripts
  if (!isDeepStrictEqual(targetManifest, normalizedManifest)) {
    throw new Error('Packaged runtime target manifest differs beyond empty scripts normalization')
  }
  await writeFile(manifestPath, source['package.json'])
  return true
}

async function afterPack(context) {
  const platform = context.electronPlatformName
  if (platform !== 'win32' && platform !== 'darwin' && platform !== 'linux') return
  const { assertSkinLayoutCss } = await import('../../../scripts/verify-skin-layout-css.mjs')
  assertSkinLayoutCss()
  await writeWindowsUpdateConfiguration(context)
  if (platform === 'win32') require('./build-windows-runtime-console.cjs')(join(context.appOutDir, 'resources'))
  const target = packingTargetFromContext(context)
  const nodeModulesRoot = packagedNodeModulesRoot(context)
  const restoredOfficialManifest = await restoreOfficialRuntimeManifest(nodeModulesRoot, { stagingRoot: context.appOutDir })
  const restoredPeers = await restoreRequiredPackagedPeers(nodeModulesRoot)
  const restoredNativeBindings = await restoreRequiredNativeBindings(nodeModulesRoot, target)
  const restoredAstPackages = await restoreWindowsAstPayload(nodeModulesRoot, target)
  const restoredSkinAssets = await restoreAllBundledSkinAssets(nodeModulesRoot)
  const report = await prunePackagedRuntime(nodeModulesRoot, target)
  await externalizeBrowserElectron(nodeModulesRoot, report)
  report.sanitizedCredentialFiles = await removeBundledClientKeys(nodeModulesRoot)
  await mkdir(join(dirname(nodeModulesRoot), 'runtime-support'), { recursive: true })
  const { writeDesktopDisplayIndex } = await import('./desktop-display-index.mjs')
  report.desktopDisplayIndex = await writeDesktopDisplayIndex(nodeModulesRoot)
  if (platform === 'win32') {
    const { writeStartupSources } = await import('./desktop-startup-sources.mjs')
    report.startupSources = await writeStartupSources(nodeModulesRoot)
    const { writeStartupManifests } = await import('./desktop-startup-manifests.mjs')
    report.startupManifests = await writeStartupManifests(nodeModulesRoot)
  }
  await verifyPrivateReleaseFiles(dirname(nodeModulesRoot))
  report.restoredPeers = restoredPeers
  report.restoredOfficialManifest = restoredOfficialManifest
  report.restoredNativeBindings = restoredNativeBindings
  report.restoredAstPackages = restoredAstPackages
  report.restoredSkinAssets = restoredSkinAssets
  const outputPath = join(context.outDir, 'runtime-prune-report.json')
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`)
  process.stdout.write(
    `  - pruned desktop runtime  files=${report.removedFiles} bytes=${report.removedBytes} optimizedFiles=${report.optimizedFiles} optimizedBytes=${report.optimizedBytes}\n`,
  )
}

module.exports = afterPack
module.exports.restoreOfficialRuntimeManifest = restoreOfficialRuntimeManifest
module.exports.classifyPrunableFile = classifyPrunableFile
module.exports.packageSupportsPlatform = packageSupportsPlatform
module.exports.prunePackagedRuntime = prunePackagedRuntime
module.exports.verifyWindowsOfficePayload = verifyWindowsOfficePayload
module.exports.externalizeBrowserElectron = externalizeBrowserElectron
module.exports.pruneEmptyMaterialDirectories = pruneEmptyMaterialDirectories
module.exports.pruneNestedElectronLocales = pruneNestedElectronLocales
module.exports.restoreRequiredPackagedPeers = restoreRequiredPackagedPeers
module.exports.restoreRequiredNativeBindings = restoreRequiredNativeBindings
module.exports.restoreWindowsAstPayload = restoreWindowsAstPayload
module.exports.verifyWindowsAstPayload = verifyWindowsAstPayload
module.exports.restoreBundledSkinAssets = restoreBundledSkinAssets
module.exports.verifyBundledSkinAssets = verifyBundledSkinAssets
module.exports.refreshAuditedSkinAsset = refreshAuditedSkinAsset
module.exports.restoreAllBundledSkinAssets = restoreAllBundledSkinAssets
module.exports.packingTargetFromContext = packingTargetFromContext
module.exports.packagedNodeModulesRoot = packagedNodeModulesRoot
module.exports.DEFAULT_PACKING_TARGET = DEFAULT_PACKING_TARGET
