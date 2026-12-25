import { readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { stringify } from 'yaml'

import {
  boot,
  composeEntries,
  createRuntimeResolution,
  installFailLoud,
  loadLayeredEnv,
  loadOptionalPatches,
  loadOverlayPatches,
  loadProfileDirectory,
  PluginPackages,
  prepareProfilePatches,
  readProfilePatches,
} from '@deepseek-ai/dsh-app-boot'
import { provideCmdline } from '@deepseek-ai/dsh-cmdline'
import { installProxyFromEnvironment, proxyEnvironmentForChild, proxyRouteFor } from '@deepseek-ai/dsh-http-proxy'
import { DSH_LAUNCH_ENVIRONMENT_KEY } from '@deepseek-ai/dsh-launch-environment'
import {
  createRuntimePipeServer,
  RUNTIME_PIPE_ADDRESS_ENV,
  RUNTIME_PIPE_GENERATION_ENV,
  RUNTIME_PIPE_READY_LINE,
  RUNTIME_PIPE_TOKEN_ENV,
} from './runtime-pipe.mjs'
import { createDesktopPipeSessionCookie, installLegacyConnectionAdmission, mergeDesktopPipeCookies, openDesktopPipeWebSocket } from './runtime-cookie.mjs'
import { DESKTOP_PROFILE_NAME, desktopProfileDirectory, isDesktopProfileName } from './desktop-profile-identity.mjs'
import { desktopLocalPath } from './desktop-remote-path.mjs'
import {
  consumeRuntimeShutdownControl, listenRuntimeShutdownControl, WINDOWS_RUNTIME_CLEANUP_TIMEOUT_MS,
} from './runtime-shutdown-control.mjs'
import { createRuntimeEventStreamDrain } from './runtime-stream-drain.mjs'
import { consumeRuntimeReviewDeviceGate } from './runtime-review-device-gate.mjs'
import { createRuntimeStartupTiming } from './runtime-startup-timing.mjs'
import { installStartupDirectoryResolver } from './runtime-startup-directories.mjs'
import { installStartupManifests } from './runtime-startup-manifests.mjs'
import { claimStartupSources } from './runtime-startup-sources.mjs'
import { createDesktopFrontendFetch } from './runtime-frontend-assets.mjs'
import {
  captureRelocationSessionCatalog, finalizeRuntimeReadiness, readRelocationCatalogExpectation,
  RUNTIME_HTTP_READY_LINE, RUNTIME_RELOCATION_VERIFY_ENV, verifyRelocatedSessionCatalog,
} from './runtime-readiness.mjs'
import { transportBootstrapScript } from './runtime-renderer-bootstrap.mjs'
import { workbenchFeatureRows } from './workbench-bundle-presentation.mjs'
import { createRuntimeAccountCallback } from './runtime-account-callback.mjs'
import { fetchDesktopConnectionApi, openDesktopWireStream } from './runtime-wire-stream.mjs'
import { adaptDesktopClientHmrPatches, DESKTOP_CLIENT_HMR_PACKAGE } from './runtime-client-hmr.mjs'
import { installDesktopProfileComposition } from './runtime-profile-composition.mjs'
import { adaptDesktopRemoteWebPatches } from './runtime-remote-web-patches.mjs'
import { adaptRuntimeAgentTeamPatches } from './runtime-agent-team-migration.mjs'
import { adaptDesktopBrowserComponentPatches } from './runtime-browser-component-patches.mjs'
import { adaptComputerUseEntries, installComputerUseHandoff } from './runtime-computer-use-patches.mjs'
import { adaptRuntimeOptionalContextSafety } from './runtime-optional-context-safety.mjs'
import { adaptDesktopPrivacyPatches, initializeRuntimePrivacyPolicy, loadPrivacyLaunchEnvironment, readProjectedPrivacyPolicy } from './runtime-privacy-policy.mjs'
import { createDesktopPrivacyService } from './runtime-privacy-service.mjs'
import { installRuntimeSystemProxy } from './runtime-system-proxy.mjs'
import { activeModelProviderHosts, desktopProviderSnapshotResponse } from './runtime-privacy-provider-hosts.mjs'
import { installChildPrivacyBoundaries } from './runtime-privacy-environment.mjs'
import { adaptDesktopCommunityIndexPatches, installDesktopWorkshopIndexFetch, installDesktopWorkshopInventory } from './runtime-community-index.mjs'
import { installDesktopContextPriceCatalogFetch } from './runtime-context-price-catalog.mjs'
import { installDesktopSubagentListCompatibility } from './runtime-subagent-list-compat.mjs'
import { desktopPackageAliases } from './desktop-package-identity.mjs'
import { installPackagedWorkspaceResolution } from './packaged-workspace-resolution.mjs'
import { installDesktopMarketTeamCompatibility } from './runtime-market-team-compat.mjs'
import { createDesktopConfigurationGuard } from './runtime-config-identity.mjs'
import { DESKTOP_CREDENTIAL_SERVICE, loadCredentialStorage } from './connectors/runtime-credential-storage.mjs'
import {
  adaptRuntimeLegacySettingsPatches,
  diagnoseRuntimeLegacySettingsHealth,
  prepareRuntimeLegacySettings,
  readRecoveredRuntimeProfile,
} from './runtime-legacy-settings.mjs'

const NAME = 'dsh-desktop'
const PROFILE_ROOT_FILENAME = 'cordis.yml'
const PROFILE_ROOT_CONFIG = '# Electron-owned DSH profile root; composition is supplied as patch layers.\n[]\n'
const require = createRequire(import.meta.url)
const defaultInstallAnchor = require.resolve('@deepseek-ai/dsh/package.json')

function adaptPreparedDesktopPatches(patches) {
  return adaptRuntimeOptionalContextSafety(patches).map(patch => Array.isArray(patch.insert)
    ? { ...patch, insert: adaptComputerUseEntries(patch.insert) } : patch)
}

async function reloadDesktopProfile(ctx, rootConfig, compose) {
  const loader = ctx.get('loader')
  const rootUrl = pathToFileURL(rootConfig).href
  const entry = [...loader.entries()].find(candidate =>
    candidate.options.name === 'cordis:include' && candidate.options.config?.path === rootUrl)
  if (!entry) throw new Error('live desktop patch reload could not find the root Include entry')
  const patches = adaptPreparedDesktopPatches(prepareProfilePatches(ctx, compose(), pathToFileURL(dirname(rootConfig)).href + '/', NAME))
  const { patches: _oldPatches, ...config } = entry.options.config
  await entry.update({ config: { ...config, patches } })
}

function watchDesktopUserPatches(ctx, filename, rootConfig, compose) {
  return ctx.get('hmr').registerConfig(filename, () => reloadDesktopProfile(ctx, rootConfig, compose))
}

function runtimePipeIdentityFromEnvironment(environment = process.env) {
  const address = environment[RUNTIME_PIPE_ADDRESS_ENV]
  if (address === undefined || address === '') return undefined
  return {
    address,
    token: environment[RUNTIME_PIPE_TOKEN_ENV],
    generation: environment[RUNTIME_PIPE_GENERATION_ENV],
  }
}

function resolveFrontendDist() {
  const webAppRequire = createRequire(require.resolve('@deepseek-ai/dsh-web-app/package.json'))
  return join(dirname(webAppRequire.resolve('@deepseek-ai/dsh-web-frontend/package.json')), 'dist')
}

function createDesktopPipeFetch(ctx, accountCallbackOrigin, sessionCookie, getProviderHosts) {
  const api = ctx.connection.createSharedFetchHandler('/api')
  const frontendFetch = createDesktopFrontendFetch({
    dist: resolveFrontendDist(),
    authorizeIndex: request => ctx.webServer.authorizeIndex(request),
    renderIndex: (html, peer) => ctx.webServer.renderIndex(html, peer ?? ctx.connection.browserPeer),
    bootstrap: `<script>${transportBootstrapScript({ accountCallbackOrigin, workbenchFeatures: workbenchFeatureRows(), primeEvents: true })}</script>`,
  })
  ctx.effect(() => ctx.webServer.registerFallback({ resource: frontendFetch }), 'desktop: private frontend resources')
  return async (sourceRequest) => {
    const snapshot = desktopProviderSnapshotResponse(sourceRequest, getProviderHosts)
    if (snapshot !== undefined) return snapshot
    const headers = new Headers(sourceRequest.headers)
    const sourceCookie = headers.get('cookie')
    const browserCookie = await sessionCookie()
    headers.set('cookie', mergeDesktopPipeCookies(browserCookie, sourceCookie))
    const request = new Request(sourceRequest, { headers })
    const url = new URL(request.url)
    const localPath = desktopLocalPath(url.pathname)
    const redirected = localPath !== url.pathname
    if (redirected) url.pathname = localPath
    const localRequest = redirected ? new Request(url, request) : request
    const route = ctx.webServer.match(url.pathname)
    const ownerStats = url.pathname === '/api/live-stats/stats' && route?.path === url.pathname
      && url.searchParams.get('delegatedCost') === '1'
    const ownerRun = route?.path === url.pathname && (url.pathname === '/api/dsh-task-board/v3/run-cost'
      || url.pathname === '/api/dsh-task-board/v3/delivery')
    const ownerGrowth = route?.path === url.pathname && (
      url.pathname === '/api/dsh-memory/growth-observations' || url.pathname === '/api/dsh-memory/growth-memory-review'
      || url.pathname === '/api/dsh-task-board/v3/growth-report')
    const memoryPending = route?.path === '/api/dsh-memory' && (url.pathname === '/api/dsh-memory/pending'
      || url.pathname.startsWith('/api/dsh-memory/pending/'))
    // Only the authenticated Desktop pipe enters the local owner scope.
    // The LAN gateway forwards only its paired mobile endpoints.
    if (!redirected && (ownerStats || ownerRun || ownerGrowth || memoryPending || url.pathname.startsWith('/api/dsh-agent-inbox/')
      || url.pathname.startsWith('/api/dsh-privacy-shield/') || url.pathname === '/api/dsh-ssh/hosts/import-legacy')) {
      const userScope = ctx.get('userScope', false)
      const access = userScope?.desktopScope()
      if (access !== undefined) return userScope.run(access, () => ctx.webServer.fetch(localRequest))
      if (!ownerStats && !memoryPending) return new Response(null, { status: 403 })
    }
    if (route !== undefined && route.path !== '/api' && route.path !== '/plugins') return ctx.webServer.fetch(localRequest)
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return fetchDesktopConnectionApi(ctx, api, localRequest)
    if (url.pathname === '/plugins' || url.pathname.startsWith('/plugins/')) return ctx.clientModules.fetchBundle(localRequest)
    if (route !== undefined) return ctx.webServer.fetch(localRequest)
    return frontendFetch(localRequest)
  }
}

function parseArguments(argv) {
  const result = { profile: undefined, patchFiles: [], args: [], dumpConfig: false, dshCliPath: undefined }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--dump-config') {
      result.dumpConfig = true
      continue
    }
    if (argument === '--profile' || argument === '--patch' || argument === '--dsh-cli') {
      const value = argv[index + 1]
      if (value === undefined || value === '') throw new Error(`${argument} needs a value`)
      if (argument === '--profile') result.profile = value
      else if (argument === '--patch') result.patchFiles.push(value)
      else result.dshCliPath = value
      index += 1
      continue
    }
    result.args.push(argument)
  }
  if (result.profile === undefined) throw new Error('--profile needs a value')
  if (!isDesktopProfileName(result.profile)) throw new Error('profile name is invalid')
  return result
}

function resolveInstallAnchor(dshCliPath) {
  if (dshCliPath === undefined) return defaultInstallAnchor
  if (!isAbsolute(dshCliPath) || basename(dshCliPath).toLowerCase() !== 'bin.js') {
    throw new Error('--dsh-cli must name an absolute @deepseek-ai/dsh lib/bin.js path')
  }
  const libDirectory = dirname(dshCliPath)
  if (basename(libDirectory).toLowerCase() !== 'lib') {
    throw new Error('--dsh-cli must name an absolute @deepseek-ai/dsh lib/bin.js path')
  }
  const manifestPath = join(dirname(libDirectory), 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (manifest?.name !== '@deepseek-ai/dsh') {
    throw new Error('--dsh-cli package is not @deepseek-ai/dsh')
  }
  return manifestPath
}

function createReadySignal() {
  let committed = false
  const listeners = new Set()
  return {
    service: {
      onReady(listener) {
        if (committed) {
          listener()
          return () => {}
        }
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
    commit() {
      if (committed) return
      committed = true
      for (const listener of [...listeners]) listener()
      listeners.clear()
    },
  }
}

let restoreManifests

async function run() {
  // Node executes the material launcher, including during config dumps and
  // profile preparation before the Cordis context has been constructed.
  const appRoot = dirname(require.resolve('../package.json'))
  if (basename(appRoot) === 'app.asar.unpacked') {
    installPackagedWorkspaceResolution(join(appRoot, 'node_modules'), desktopPackageAliases)
  }
  // Consume before layered environment loading so plugins and their children
  // never inherit the Desktop's private stop capability.
  const shutdownControl = consumeRuntimeShutdownControl()
  const reviewDeviceGate = consumeRuntimeReviewDeviceGate()
  const invocation = parseArguments(process.argv.slice(2))
  const markStartup = createRuntimeStartupTiming({
    enabled: !invocation.dumpConfig,
    emit: line => process.stdout.write(`${line}\n`),
  })
  // Entry includes Node initialization and this module's static dependency graph.
  markStartup('entry')
  const relocationVerification = process.env[RUNTIME_RELOCATION_VERIFY_ENV]
  delete process.env[RUNTIME_RELOCATION_VERIFY_ENV]
  const dshHome = process.env.DSH_HOME
  if (typeof dshHome !== 'string' || dshHome === '') throw new Error('DSH_HOME is required')
  const credentialStorage = await loadCredentialStorage()
  process.env.DSH_CLIENT_VERSION ??= require('../package.json').version

  const communityAvailable = process.env.DSH_DESKTOP_COMMUNITY_TELEMETRY_AVAILABLE === '1'
  const initialPrivacy = invocation.dumpConfig || invocation.profile !== DESKTOP_PROFILE_NAME
    ? readProjectedPrivacyPolicy(dshHome, communityAvailable) : await initializeRuntimePrivacyPolicy(dshHome, communityAvailable)
  const { environment, baseline: launchBaseline } = loadPrivacyLaunchEnvironment(process.env, initialPrivacy.config, () => loadLayeredEnv(NAME))
  const releaseProxy = await installProxyFromEnvironment(environment, message => {
    process.stderr.write(`${NAME}: ${message}\n`)
  })
  const hasExplicitProxy = proxyRouteFor('https://example.invalid').proxied
    || proxyRouteFor('http://example.invalid').proxied
    || Boolean(
      environment.get('HTTP_PROXY')?.value?.trim()
      || environment.get('http_proxy')?.value?.trim()
      || environment.get('HTTPS_PROXY')?.value?.trim()
      || environment.get('https_proxy')?.value?.trim()
      || environment.get('ALL_PROXY')?.value?.trim()
      || environment.get('all_proxy')?.value?.trim(),
    )
  const systemProxy = invocation.dumpConfig ? undefined : await installRuntimeSystemProxy({
    disabled: process.env.DSH_DESKTOP_API_PROXY_DIRECT === '1',
    hasExplicitProxy,
  })
  const releaseWorkshop = invocation.profile === DESKTOP_PROFILE_NAME ? installDesktopWorkshopIndexFetch() : undefined
  const releaseContextPrices = invocation.profile === DESKTOP_PROFILE_NAME ? installDesktopContextPriceCatalogFetch() : undefined
  const privacy = invocation.dumpConfig ? undefined : await createDesktopPrivacyService(dshHome, initialPrivacy, communityAvailable, launchBaseline, url => {
    const route = proxyRouteFor(url)
    return route.proxied ? route.proxy : systemProxy?.proxyForUrl(url)
  })
  const adaptPrivacy = patches => adaptDesktopPrivacyPatches(patches, privacy?.getConfig() ?? initialPrivacy.config, composeEntries, launchBaseline)
  const disposeProxy = async () => { await privacy?.close(); await systemProxy?.close(); releaseContextPrices?.(); releaseWorkshop?.(); await releaseProxy() }
  markStartup('environment')
  const packagedWindows = process.platform === 'win32' && basename(appRoot) === 'app.asar.unpacked'
  // The SDK walks the installation closure while creating the profile resolution.
  if (packagedWindows && !invocation.dumpConfig) restoreManifests = installStartupManifests(appRoot)
  const profileDir = desktopProfileDirectory(dshHome, invocation.profile)
  const installAnchor = resolveInstallAnchor(invocation.dshCliPath)
  const runtimeManifest = JSON.parse(readFileSync(installAnchor, 'utf8'))
  process.env.DSH_DESKTOP_EMBEDDED_RUNTIME_VERSION = runtimeManifest.version
  const pipeIdentity = runtimePipeIdentityFromEnvironment()
  const profile = await readRecoveredRuntimeProfile({
    home: dshHome,
    read: () => loadProfileDirectory(NAME, profileDir, installAnchor),
  })
  const resolution = await createRuntimeResolution({ installAnchor, profile, home: dshHome })
  const profileContext = {
    name: invocation.profile,
    dir: profile.dir,
    patchPath: profile.patchPath,
    installAnchor,
    startedBundles: profile.layers.map(layer => layer.packageName),
    cwd: process.cwd(),
    home: dshHome,
    overlayPaths: invocation.patchFiles.map(path => resolve(path)),
    overlays: invocation.patchFiles.flatMap(path => loadOverlayPatches(NAME, resolve(path))),
    // The SDK translates this opt-out to removing an entire row. Desktop
    // enforces the same opt-out through the registered service's native mode.
    telemetryDisabledEnv: undefined,
  }
  const rootConfig = join(profile.dir, PROFILE_ROOT_FILENAME)
  writeFileSync(rootConfig, PROFILE_ROOT_CONFIG)
  markStartup('profile')

  const homePatchPath = join(dshHome, 'cordis.patch.yml')
  const bundlePatches = profile.layers.flatMap(layer => layer.patches)
  const homePatches = loadOptionalPatches(NAME, homePatchPath) ?? []
  const baseLayers = [bundlePatches, profile.patches, homePatches, profileContext.overlays]
  const rawPatches = adaptDesktopCommunityIndexPatches(
    adaptDesktopBrowserComponentPatches(adaptRuntimeAgentTeamPatches(baseLayers.flat())),
    { layers: baseLayers, profileName: invocation.profile, enableWorkshop: true },
  )
  const allPatches = adaptDesktopClientHmrPatches(adaptDesktopRemoteWebPatches(rawPatches, invocation.profile), {
    enabled: profile.layers.some(layer => layer.packageName === DESKTOP_CLIENT_HMR_PACKAGE),
  })
  const configurationGuard = createDesktopConfigurationGuard()
  markStartup('patches')
  if (invocation.dumpConfig) {
    process.stdout.write(stringify(adaptComputerUseEntries(composeEntries(adaptPrivacy(allPatches)))))
    await disposeProxy()
    return
  }

  const legacySettings = await prepareRuntimeLegacySettings({
    home: dshHome,
    profilePatchPath: profile.patchPath,
    patches: allPatches,
  })
  configurationGuard.record(rawPatches, legacySettings.patches)
  markStartup('legacy-settings')
  let migrationCommitted = false
  const startupPatches = adaptPrivacy(legacySettings.patches)
  const composeLive = () => {
    const current = loadProfileDirectory(NAME, profile.dir, installAnchor)
    const raw = adaptDesktopCommunityIndexPatches(
      adaptDesktopBrowserComponentPatches(adaptRuntimeAgentTeamPatches(readProfilePatches(NAME, profileContext, current))),
      { profileName: invocation.profile, enableWorkshop: true, userPatches: [
        ...current.patches,
        ...(loadOptionalPatches(NAME, homePatchPath) ?? []),
      ] },
    )
    const mapped = adaptDesktopClientHmrPatches(adaptDesktopRemoteWebPatches(raw, invocation.profile), {
      enabled: current.layers.some(layer => layer.packageName === DESKTOP_CLIENT_HMR_PACKAGE),
    })
    const adapted = adaptRuntimeLegacySettingsPatches(mapped)
    configurationGuard.record(raw, adapted)
    return adaptPrivacy(adapted)
  }
  let ctx
  const getProviderHosts = () => {
    try { return activeModelProviderHosts(ctx?.get('llm'), ctx?.get('settings')) }
    catch { return [] }
  }
  let pipeServer
  let accountCallback
  let closeShutdownControl
  const eventStreams = createRuntimeEventStreamDrain()
  let shuttingDown = false
  let forceTimer
  const shutdown = async (code, { captureCatalog = false, acknowledge = false } = {}) => {
    if (shuttingDown) {
      process.exit(code)
      return
    }
    shuttingDown = true
    if (!acknowledge) closeShutdownControl?.()
    const shutdownStarted = performance.now()
    const markShutdown = phase => process.stdout.write(`[runtime-shutdown] ${phase}=${Math.round(performance.now() - shutdownStarted)}ms\n`)
    const cleanupTimeout = process.platform === 'win32' ? WINDOWS_RUNTIME_CLEANUP_TIMEOUT_MS : 5_000
    const scheduleCleanupDeadline = () => {
      forceTimer = setTimeout(() => {
        markShutdown('cleanup-timeout')
        process.exit(code)
      }, cleanupTimeout)
      forceTimer.unref()
    }
    if (!captureCatalog) scheduleCleanupDeadline()
    try {
      const drained = pipeIdentity === undefined ? await eventStreams.drain(ctx?.get('webServer')?.port) : 0
      process.stdout.write(`[desktop] completed ${drained} event streams before Runtime disposal\n`)
      eventStreams.dispose()
      await accountCallback?.close()
      await pipeServer?.close()
      markShutdown('transport-closed')
      let catalog
      if (captureCatalog) {
        // The parent bounds the relocation shutdown. Allow the SDK to flush
        // before taking the snapshot and start the normal disposal timer after it.
        try { catalog = await captureRelocationSessionCatalog(ctx?.get('sessionPersistence', false)) }
        catch { process.stderr.write('[migration] could not capture source session catalog\n') }
        scheduleCleanupDeadline()
      }
      await ctx?.fiber.dispose()
      markShutdown('context-disposed')
      if (!migrationCommitted) await legacySettings.rollback()
      await disposeProxy()
      markShutdown('cleanup-complete')
      clearTimeout(forceTimer)
      process.exitCode = code
      return catalog
    } catch {
      markShutdown('cleanup-failed')
      process.exit(code)
    }
  }
  process.on('SIGTERM', () => { void shutdown(0) })
  process.on('SIGINT', () => { void shutdown(130) })
  installFailLoud(NAME, process, async () => {
    closeShutdownControl?.()
    await ctx?.fiber.dispose()
    if (!migrationCommitted) await legacySettings.rollback()
    await disposeProxy()
  })

  // Only serve verified bytes while the shipped plugin graph is booting.
  // Runtime reloads and subsequent imports keep using the normal loader.
  let releaseStartupSources = packagedWindows ? claimStartupSources(appRoot) : undefined
  const restoreDirectories = packagedWindows
    ? installStartupDirectoryResolver(appRoot, profile.dir) : undefined
  try {
    const ready = createReadySignal()
    ctx = await boot(NAME, rootConfig, startupPatches, async hostCtx => {
      ctx = hostCtx
      privacy.attach(() => hostCtx.get('loader'), async () => {
        await reloadDesktopProfile(hostCtx, rootConfig, composeLive)
        await hostCtx.get('settings')?.describe?.()
      }, getProviderHosts)
      hostCtx.provide('desktopPrivacyShield', privacy.api)
      hostCtx.provide('desktopReviewDeviceGate', reviewDeviceGate)
      if (credentialStorage !== undefined) hostCtx.provide(DESKTOP_CREDENTIAL_SERVICE, credentialStorage)
      installChildPrivacyBoundaries(hostCtx, privacy.api, () => ({ ...process.env, ...proxyEnvironmentForChild() }))
      hostCtx.provide('profileContext', profileContext)
      hostCtx.provide('desktopConfigurationGuard', configurationGuard)
      if (pipeIdentity !== undefined) hostCtx.provide('desktopAgentInbox', true)
      hostCtx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, environment)
      await hostCtx.plugin(PluginPackages, { resolution })
      if (invocation.profile === DESKTOP_PROFILE_NAME) installDesktopWorkshopInventory(hostCtx, profile.dir)
      installLegacyConnectionAdmission(hostCtx)
      installDesktopSubagentListCompatibility(hostCtx)
      installDesktopMarketTeamCompatibility(hostCtx)
      installDesktopProfileComposition(hostCtx, {
        rootUrl: pathToFileURL(rootConfig).href,
        compose: () => migrationCommitted ? composeLive() : startupPatches,
        prepare: patches => adaptPreparedDesktopPatches(prepareProfilePatches(hostCtx, patches, pathToFileURL(dirname(rootConfig)).href + '/', NAME)),
        acceptPreparedBoot: adaptPreparedDesktopPatches,
      })
      installComputerUseHandoff(hostCtx, pathToFileURL(rootConfig).href)
      provideCmdline(hostCtx, {
        args: invocation.args,
        exit: code => { void shutdown(code) },
        ready: ready.service,
      })
    })
    const loaded = releaseStartupSources?.()
    releaseStartupSources = undefined
    if (loaded) process.stdout.write(`[runtime-sources] modules=${loaded.hits} bytes=${loaded.bytes}\n`)
    markStartup('boot')

    if (relocationVerification !== undefined) {
      const expectedCatalog = await readRelocationCatalogExpectation(relocationVerification, dshHome)
      const count = await verifyRelocatedSessionCatalog(ctx.get('sessionPersistence', false), { expectedCatalog })
      process.stdout.write(`[migration] verified relocated session catalog count=${count}\n`)
    }

    if (pipeIdentity !== undefined) {
      if (ctx.get('webServer') === undefined || ctx.webServer.port !== 0 || typeof ctx.webServer.fetch !== 'function') {
        throw new Error('desktop pipe mode requires the no-listener WebRoute adapter')
      }
      if (ctx.get('connection') === undefined || ctx.get('clientModules') === undefined || ctx.get('typertGateway') === undefined) {
        throw new Error('desktop pipe mode requires connection, clientModules, and typertGateway services')
      }
      const webServer = ctx.webServer
      accountCallback = await createRuntimeAccountCallback({
        webServer,
        dispatch: (request, response, next) => ctx.waterfall(webServer, 'webserver/request', request, response, next),
      })
      const sessionCookie = createDesktopPipeSessionCookie(ctx)
      pipeServer = await createRuntimePipeServer({
        identity: pipeIdentity,
        runtimeVersion: runtimeManifest.version,
        profile: invocation.profile,
        fetch: createDesktopPipeFetch(ctx, accountCallback.origin, sessionCookie, getProviderHosts),
        openStream: (endpoint, payload, signal) => openDesktopWireStream(ctx, endpoint, payload, signal),
        openDuplex: (endpoint, payload, input, signal) => endpoint === 'websocket'
          ? openDesktopPipeWebSocket(ctx.webServer, endpoint, payload, input, signal, sessionCookie)
          : openDesktopWireStream(ctx, endpoint, payload, signal, input),
      })
    }

    closeShutdownControl = await listenRuntimeShutdownControl(shutdownControl, () => shutdown(0, { acknowledge: true }), {
      relocate: () => shutdown(0, { captureCatalog: true, acknowledge: true }),
      // After cleanup, let the controller finish reading the acknowledgement
      // before exiting regardless of unrelated surviving handles.
      onStopped: () => process.exit(process.exitCode ?? 0),
    })
    markStartup('transport')

    if (profile.patchReload === 'live' && ctx.fiber.state === 2 && ctx.get('loader') !== undefined) {
      if (ctx.get('hmr') === undefined) {
        if (ctx.get('timer') === undefined) await ctx.loader.create({ name: '@deepseek-ai/cordis-plugin-timer' })
        await ctx.loader.create({ name: '@deepseek-ai/cordis-plugin-hmr', config: { root: [] } })
      }
      await watchDesktopUserPatches(ctx, profile.patchPath, rootConfig, composeLive)
      await watchDesktopUserPatches(ctx, homePatchPath, rootConfig, composeLive)
    }
    if (!shuttingDown && ctx.fiber.state === 2 && ctx.get('loader') !== undefined) {
      await legacySettings.commit({ verify: async ({ patches }) => {
        const health = await diagnoseRuntimeLegacySettingsHealth(ctx, { patches })
        if (!health.healthy) process.stderr.write(`[legacy-settings-health] ${JSON.stringify(health)}\n`)
        return health.healthy
      } })
      migrationCommitted = true
      markStartup('settings-commit')
      await finalizeRuntimeReadiness({
        commit: () => {
          ready.commit()
          markStartup('sdk-startup')
        },
        hmr: ctx.get('hmr'),
        isStopping: () => shuttingDown,
        announce: () => {
          markStartup('hmr-settled')
          if (pipeIdentity !== undefined) process.stdout.write(`${RUNTIME_PIPE_READY_LINE}\n`)
          markStartup('ready')
          if (pipeIdentity === undefined) process.stdout.write(`${RUNTIME_HTTP_READY_LINE}\n`)
        },
      })
    } else if (!migrationCommitted) {
      throw new Error('desktop Runtime did not reach migration commit readiness')
    }
  } catch (error) {
    releaseStartupSources?.()
    closeShutdownControl?.()
    await accountCallback?.close()
    await pipeServer?.close()
    await ctx?.fiber.dispose()
    if (!migrationCommitted) await legacySettings.rollback()
    await disposeProxy()
    throw error
  } finally {
    restoreDirectories?.()
  }
}

try {
  await run()
} catch (error) {
  // After cleanup, the parent needs the child exit to finish startup recovery.
  const diagnostic = error instanceof Error ? error.stack ?? error.message : String(error)
  process.stderr.write(`${NAME}: ${diagnostic}\n`, () => process.exit(1))
} finally {
  // Release an unclaimed preload on an early return or setup failure.
  claimStartupSources()
  const hits = restoreManifests?.()
  if (hits) process.stdout.write(`[runtime-manifests] reused=${hits} archived=${restoreManifests.archived}\n`)
}
