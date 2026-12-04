import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { classifyUpdateError, UPDATE_TIMEOUT_CODES, updateDiagnostic } from './update-diagnostics.mjs'
import { applyElectronProxyConfiguration } from './network-proxy.mjs'

import { emitBestEffort } from './best-effort-events.mjs'
import {
  DEFAULT_UPDATE_CHANNEL,
  evaluateUpdateForChannel,
  normalizeUpdateChannel,
  updateChannelConfiguration,
} from './release-channel.mjs'

export const UPDATE_STARTUP_DELAY_MS = 15_000
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
export const UPDATE_INSTALL_LAUNCH_TIMEOUT_MS = 10_000
export const UPDATE_INSTALL_PREPARATION_TIMEOUT_MS = 30_000

const MAX_RELEASE_NOTES_LENGTH = 7_000

function decodeHtmlEntities(value) {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
}

function normalizeNoteText(value) {
  return decodeHtmlEntities(String(value || ''))
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p\s*>/gi, '\n\n')
    .replace(/<li(?:\s[^>]*)?>/gi, '- ')
    .replace(/<\/(?:h[1-6]|li|ul|ol|div)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '- ')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function normalizeReleaseNotes(releaseNotes) {
  const notes = Array.isArray(releaseNotes)
    ? releaseNotes.map((entry) => {
      const version = entry?.version ? `版本 / Version ${entry.version}` : ''
      return [version, normalizeNoteText(entry?.note)].filter(Boolean).join('\n')
    }).filter(Boolean).join('\n\n')
    : normalizeNoteText(releaseNotes)
  if (!notes) return '未提供此版本的发行说明。\nNo release notes were provided for this version.'
  if (notes.length <= MAX_RELEASE_NOTES_LENGTH) return notes
  return `${notes.slice(0, MAX_RELEASE_NOTES_LENGTH - 48).trimEnd()}\n\n发行说明已截断。 / Release notes truncated.`
}

export function formatUpdateDetails(info, currentVersion) {
  const header = [
    `当前版本 / Current version: ${currentVersion}`,
    `新版本 / New version: ${info?.version || 'unknown'}`,
    info?.releaseName ? `发行 / Release: ${normalizeNoteText(info.releaseName)}` : '',
    info?.releaseDate ? `发布时间 / Published: ${new Date(info.releaseDate).toLocaleString()}` : '',
  ].filter(Boolean)
  return `${header.join('\n')}\n\n更新内容 / What's new\n${normalizeReleaseNotes(info?.releaseNotes)}`
}

function asErrorMessage(error) {
  return error instanceof Error ? error.message : String(error || 'Unknown update error')
}

export class DesktopUpdateController extends EventEmitter {
  // One controller owns the updater for one Desktop process lifetime.
  #lifetime

  constructor({
    updater,
    getWindow,
    currentVersion,
    enabled,
    installDirectory,
    log = () => {},
    beforeInstall = async () => {},
    onInstallFailure = async () => {},
    downloadRouter,
    scheduleStore,
    isOnline = () => true,
    updateChannel = DEFAULT_UPDATE_CHANNEL,
    unavailableReason = undefined,
    installLaunchTimeoutMs = UPDATE_INSTALL_LAUNCH_TIMEOUT_MS,
    installPreparationTimeoutMs = UPDATE_INSTALL_PREPARATION_TIMEOUT_MS,
    setTimeoutFn = setTimeout,
    setIntervalFn = setInterval,
    clearTimeoutFn = clearTimeout,
    clearIntervalFn = clearInterval,
  }) {
    super()
    this.updater = updater
    if (updater && installDirectory !== undefined) updater.installDirectory = installDirectory
    this.getWindow = getWindow
    this.currentVersion = currentVersion
    this.enabled = Boolean(enabled && updater)
    this.log = log
    this.beforeInstall = beforeInstall
    this.onInstallFailure = onInstallFailure
    this.downloadRouter = downloadRouter
    this.scheduleStore = scheduleStore
    this.isOnline = isOnline
    this.updateChannel = normalizeUpdateChannel(updateChannel)
    this.unavailableReason = typeof unavailableReason === 'string' && unavailableReason.length > 0
      ? unavailableReason
      : undefined
    this.installLaunchTimeoutMs = installLaunchTimeoutMs
    this.installPreparationTimeoutMs = installPreparationTimeoutMs
    this.setTimeoutFn = setTimeoutFn
    this.setIntervalFn = setIntervalFn
    this.clearTimeoutFn = clearTimeoutFn
    this.clearIntervalFn = clearIntervalFn
    this.checking = false
    this.downloading = false
    this.installing = false
    this.installOperation = undefined
    this.manualCheck = false
    this.updateAttempt = undefined
    this.updateStage = 'unknown'
    this.lastDiagnosticTransition = undefined
    this.startupTimer = undefined
    this.intervalTimer = undefined
    this.installTimer = undefined
    this.installPreparationTimer = undefined
    this.listeners = []
    this.status = Object.freeze({ phase: 'idle', currentVersion, visible: false })
  }

  start() {
    if (!this.enabled || this.#lifetime) return
    this.#lifetime = new AbortController()
    this.updater.autoDownload = false
    this.updater.autoInstallOnAppQuit = false
    this.#configureUpdateChannel()
    this.updater.fullChangelog = false
    this.#listen('update-available', (info) => void this.#handleAvailable(info))
    this.#listen('update-not-available', () => void this.#handleNotAvailable())
    this.#listen('download-progress', (progress) => this.#handleProgress(progress))
    this.#listen('update-downloaded', (info) => void this.#handleDownloaded(info))
    this.#listen('error', (error) => {
      // The routed download owns failures, including SDK errors emitted before
      // its promise rejects and the provider is restored.
      if (!this.downloading || !this.downloadRouter) void this.#handleError(error)
    })
    this.startupTimer = this.setTimeoutFn(() => void this.check(), UPDATE_STARTUP_DELAY_MS)
    this.intervalTimer = this.setIntervalFn(() => void this.check(), UPDATE_CHECK_INTERVAL_MS)
    this.startupTimer?.unref?.()
    this.intervalTimer?.unref?.()
  }

  dispose() {
    this.#lifetime ??= new AbortController()
    if (this.#lifetime.signal.aborted) return
    this.#lifetime.abort(new Error('update controller disposed'))
    this.installPreparationAbort?.abort(new Error('update preparation disposed'))
    if (this.startupTimer) this.clearTimeoutFn(this.startupTimer)
    if (this.intervalTimer) this.clearIntervalFn(this.intervalTimer)
    if (this.installTimer) this.clearTimeoutFn(this.installTimer)
    if (this.installPreparationTimer) this.clearTimeoutFn(this.installPreparationTimer)
    this.installPreparationTimer = undefined
    for (const [event, listener] of this.listeners) this.updater?.removeListener(event, listener)
    this.listeners = []
    this.checking = false
    this.downloading = false
    this.manualCheck = false
    this.updateAttempt = undefined
    this.pendingCheck = undefined
    this.installing = false
    this.installOperation = undefined
    this.installTimer = undefined
    this.#setProgress(-1)
  }

  async check({ manual = false } = {}) {
    const signal = this.#lifetime?.signal
    if (signal?.aborted) return false
    if (!this.enabled) {
      if (manual) {
        this.#publish({
          phase: 'unavailable',
          visible: true,
          ...(this.unavailableReason ? { reason: this.unavailableReason } : {}),
        })
      }
      return false
    }
    if (!signal) return false
    if (this.checking || this.downloading || this.installing || this.status.phase === 'ready') {
      if (manual) {
        if (this.checking) this.manualCheck = true
        this.#publish({ ...this.status, visible: true })
      }
      return false
    }
    if (!manual) {
      const previousAttempt = this.updateAttempt
      const channel = this.updateChannel
      const allowed = await this.#schedule('shouldCheck', channel)
      // A manual or scheduled check may have started (and even finished) during this read.
      if (signal.aborted || this.updateAttempt !== previousAttempt) return false
      if (channel !== this.updateChannel) return this.check()
      if (allowed === false) {
        this.#appendDiagnostic('[updater] automatic check deferred by persistent cooldown')
        return false
      }
      let online = true
      try { online = this.isOnline() !== false } catch { online = true }
      if (signal.aborted) return false
      if (!online) {
        void this.#schedule('deferOffline', channel)
        this.#appendDiagnostic('[updater] automatic check deferred while system is offline')
        return false
      }
    }
    this.checking = true
    this.manualCheck = manual
    this.updateAttempt = { attemptId: randomUUID(), sourceVersion: this.currentVersion, channel: this.updateChannel, source: 'github', sourceAttempt: 0 }
    const attempt = this.updateAttempt
    this.updateStage = 'check'
    this.#configureUpdateChannel(attempt.channel)
    this.#publish({ phase: 'checking', visible: manual })
    if (signal.aborted) return false
    this.#appendDiagnostic(`[updater] checking from ${this.currentVersion}`)
    if (signal.aborted) return false
    this.#recordAttemptCadence('recordAttempt')
    const pendingCheck = Promise.withResolvers()
    this.pendingCheck = pendingCheck.promise
    try {
      signal.throwIfAborted()
      pendingCheck.resolve(this.updater.checkForUpdates())
    } catch (error) {
      pendingCheck.reject(error)
    }
    try {
      await pendingCheck.promise
      return !signal.aborted
    } catch (error) {
      if (this.checking && this.updateAttempt === attempt) await this.#handleError(error)
      return false
    } finally {
      if (this.updateAttempt === attempt) this.pendingCheck = undefined
    }
  }

  #reconcileChangedChannel(resume) {
    if (!this.checking) return false
    const attempt = this.updateAttempt
    if (attempt.deferredOutcome) return true
    if (attempt.channel === this.updateChannel) return false
    attempt.deferredOutcome = true
    // electron-updater shares its pending promise. Wait until it releases the old feed.
    const reconcile = () => {
      if (!this.checking || this.updateAttempt !== attempt) return
      attempt.deferredOutcome = false
      if (attempt.channel === this.updateChannel) return resume()
      this.#recordAttemptCadence('abandonAttempt')
      this.checking = false
      if (!this.manualCheck) this.#publish({ phase: 'idle', visible: false })
      void this.check({ manual: this.manualCheck })
    }
    void Promise.resolve(this.pendingCheck).then(reconcile, reconcile)
    return true
  }

  #listen(event, listener) {
    this.updater.on(event, listener)
    this.listeners.push([event, listener])
  }

  async #handleAvailable(info) {
    if (!this.checking || this.#reconcileChangedChannel(() => this.#handleAvailable(info))) return
    const { signal } = this.#lifetime
    const attempt = this.updateAttempt
    const decision = evaluateUpdateForChannel({
      currentVersion: this.currentVersion,
      candidateVersion: info?.version,
      channel: attempt.channel,
    })
    if (!decision.accepted) {
      const manual = this.manualCheck
      this.checking = false
      this.manualCheck = false
      this.#recordAttemptCadence('recordSuccess')
      this.#appendDiagnostic(`[updater] ignored ${info?.version || 'unknown'} on ${attempt.channel}: ${decision.reason}`)
      this.#publish({ phase: 'current', visible: manual })
      return
    }
    this.checking = false
    this.manualCheck = false
    // An available update is successful only after its download completes.
    this.#appendDiagnostic(`[updater] version ${info?.version || 'unknown'} is available`)
    this.downloading = true
    this.updateStage = 'download'
    attempt.targetVersion = info?.version
    this.#publish({
      phase: 'downloading',
      version: info?.version,
      releaseName: normalizeNoteText(info?.releaseName),
      releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
      percent: 0,
      visible: false,
    })
    if (signal.aborted) return
    this.#setProgress(0)
    try {
      signal.throwIfAborted()
      const onSource = (source) => {
        if (!this.downloading || this.updateAttempt !== attempt) return
        attempt.source = source?.id === 'github' ? 'github' : source?.id ? 'configured_mirror' : 'unknown'
        attempt.sourceAttempt = Number.isInteger(source?.attempt) ? source.attempt : 1
        const label = typeof source?.label === 'string' ? source.label.slice(0, 160) : undefined
        this.#publish({ ...this.status, phase: 'downloading', source: label })
      }
      const onRetry = (error) => {
        if (!this.downloading || this.updateAttempt !== attempt) return
        this.#logUpdateDiagnostic('retrying', error)
        this.#appendDiagnostic(`[updater] ${asErrorMessage(error)}; retrying another source`)
      }
      if (this.downloadRouter) await this.downloadRouter.downloadUpdate(info, { onSource, onRetry, signal })
      else await this.updater.downloadUpdate()
    } catch (error) {
      if (this.downloading && this.updateAttempt === attempt) await this.#handleError(error, true)
    }
  }

  async #handleNotAvailable() {
    if (!this.checking || this.#reconcileChangedChannel(() => this.#handleNotAvailable())) return
    const manual = this.manualCheck
    this.checking = false
    this.manualCheck = false
    this.#recordAttemptCadence('recordSuccess')
    this.#appendDiagnostic(`[updater] ${this.currentVersion} is up to date`)
    this.#publish({ phase: 'current', visible: manual })
  }

  #handleProgress(progress) {
    if (!this.downloading) return
    const percent = Number(progress?.percent)
    if (!Number.isFinite(percent)) return
    const bounded = Math.max(0, Math.min(100, percent))
    this.#publish({ ...this.status, phase: 'downloading', percent: bounded })
    this.#setProgress(bounded / 100)
  }

  async #handleDownloaded(info) {
    if (!this.downloading) return
    this.downloading = false
    this.#setProgress(-1)
    this.#recordAttemptCadence('recordSuccess')
    this.#appendDiagnostic(`[updater] version ${info?.version || 'unknown'} downloaded`)
    this.#publish({
      ...this.status,
      phase: 'ready',
      version: info?.version || this.status.version,
      visible: true,
    })
  }

  async install() {
    if (!this.enabled || this.#lifetime?.signal.aborted || this.status.phase !== 'ready' || this.installing) return false
    this.installing = true
    const installOperation = {}
    this.installOperation = installOperation
    const preparationAbort = new AbortController()
    this.installPreparationAbort = preparationAbort
    this.updateStage = 'prepare'
    this.#publish({ ...this.status, phase: 'installing', visible: true })
    try {
      let reportProgress = () => {}
      const { signal } = preparationAbort
      const preparation = Promise.resolve().then(() => {
        signal.throwIfAborted()
        return this.beforeInstall({ signal, onProgress: value => reportProgress(value) })
      })
      await new Promise((resolve, reject) => {
        let timer
        let settled = false
        const finish = (callback, value) => {
          if (settled) return
          settled = true
          signal.removeEventListener('abort', onAbort)
          if (timer) this.clearTimeoutFn(timer)
          if (this.installPreparationTimer === timer) this.installPreparationTimer = undefined
          callback(value)
        }
        const onAbort = () => finish(reject, signal.reason)
        preparation.then(
          (value) => finish(resolve, value),
          (error) => finish(reject, error),
        )
        if (signal.aborted) { onAbort(); return }
        signal.addEventListener('abort', onAbort, { once: true })
        const resetTimeout = () => {
          if (timer) this.clearTimeoutFn(timer)
          timer = this.setTimeoutFn(() => {
            const error = Object.assign(new Error(`update preparation did not finish before the timeout (${this.installPreparationTimeoutMs}ms)`), {
              code: UPDATE_TIMEOUT_CODES.preparation,
            })
            preparationAbort.abort(error)
          }, this.installPreparationTimeoutMs)
          this.installPreparationTimer = timer
          timer?.unref?.()
        }
        let receivedBytes = -1
        let phase
        const phases = new Set(['checking', 'waiting', 'downloading', 'verifying', 'extracting', 'activating', 'ready'])
        reportProgress = value => {
          if (settled || !phases.has(value?.phase) || !Number.isSafeInteger(value.receivedBytes) || value.receivedBytes < 0) return
          if (value.receivedBytes <= receivedBytes && value.phase === phase) return
          receivedBytes = Math.max(receivedBytes, value.receivedBytes)
          phase = value.phase
          this.#publish({ ...this.status, componentPreparation: {
            phase, receivedBytes, totalBytes: Number.isSafeInteger(value.totalBytes) ? value.totalBytes : undefined,
          } })
          resetTimeout()
        }
        resetTimeout()
      })
      if (!this.installing || this.installOperation !== installOperation) return false
      this.updateStage = 'install'
      this.#publish({ ...this.status, phase: 'installing' })
      if (this.installOperation !== installOperation) return false
      this.updater.quitAndInstall(false, true)
      if (!this.installing || this.installOperation !== installOperation) return false
      this.installTimer = this.setTimeoutFn(() => {
        if (this.installOperation !== installOperation) return
        const error = Object.assign(new Error('update installer did not start before the launch timeout'), {
          code: UPDATE_TIMEOUT_CODES.launch,
        })
        void this.#handleError(error, true)
      }, this.installLaunchTimeoutMs)
      this.installTimer?.unref?.()
      return true
    } catch (error) {
      if (this.installOperation !== installOperation) return false
      await this.#handleError(error, true)
      return false
    }
  }

  async #handleError(error, forceVisible = false) {
    if (this.status.phase === 'ready' && !this.installing) return
    if (this.#reconcileChangedChannel(() => this.#handleError(error, forceVisible))) return
    const recoverInstall = this.installing
    const attemptInProgress = this.checking || this.downloading || recoverInstall
    this.installPreparationAbort?.abort(error)
    this.installPreparationAbort = undefined
    this.installing = false
    this.installOperation = undefined
    if (this.installTimer) this.clearTimeoutFn(this.installTimer)
    this.installTimer = undefined
    if (this.installPreparationTimer) this.clearTimeoutFn(this.installPreparationTimer)
    this.installPreparationTimer = undefined
    const shouldShow = forceVisible || recoverInstall || this.manualCheck || this.downloading
    if (attemptInProgress) this.#recordAttemptCadence('recordFailure', classifyUpdateError(error).error_type)
    this.checking = false
    this.manualCheck = false
    this.downloading = false
    this.#setProgress(-1)
    const message = asErrorMessage(error)
    this.#appendDiagnostic(`[updater] ${message}`)
    this.#publish({ phase: 'error', message, visible: shouldShow }, error)
    if (recoverInstall) {
      try {
        await this.onInstallFailure(error)
      } catch (recoveryError) {
        this.#appendDiagnostic(`[updater] install recovery failed: ${asErrorMessage(recoveryError)}`)
      }
    }
  }

  getStatus() {
    return { ...this.status }
  }

  /**
   * Dismiss only the renderer surface. The updater, download router and
   * taskbar progress continue to run in the main process. Publishing the
   * hidden state prevents the next download-progress event from reopening a
   * panel the user explicitly closed.
   */
  dismiss() {
    if (this.#lifetime?.signal.aborted || this.status.visible !== true) return false
    this.#publish({ ...this.status, visible: false })
    return true
  }

  getChannel() {
    return this.updateChannel
  }

  setUpdateChannel(channel) {
    this.updateChannel = normalizeUpdateChannel(channel)
    // The provider may read these mutable settings again after a network await.
    if (this.updater && !this.#lifetime?.signal.aborted && !this.checking && !this.pendingCheck && !this.downloading && !this.installing) this.#configureUpdateChannel()
    return updateChannelConfiguration(this.updateChannel)
  }

  #configureUpdateChannel(channel = this.updateChannel) {
    const configuration = updateChannelConfiguration(channel)
    this.updater.channel = configuration.updaterChannel
    this.updater.allowPrerelease = configuration.allowPrerelease
    this.updater.allowDowngrade = configuration.allowDowngrade
  }

  #logUpdateDiagnostic(phase, error) {
    try {
      if (!this.updateAttempt) return undefined
      const update = updateDiagnostic({ ...this.updateAttempt, stage: this.updateStage, error })
      const key = `${update?.attempt_id}:${phase}:${update?.stage}:${update?.source_attempt}`
      if (update && key !== this.lastDiagnosticTransition) {
        this.lastDiagnosticTransition = key
        this.#appendDiagnostic(`[update-diagnostic] ${JSON.stringify({ phase, ...update })}`)
      }
      return update
    } catch { return undefined }
  }

  #publish(status, error) {
    if (this.#lifetime?.signal.aborted) return
    const update = this.#logUpdateDiagnostic(status.phase, error)
    this.status = Object.freeze({ currentVersion: this.currentVersion, ...status, ...(update ? { update } : {}) })
    emitBestEffort(this, 'status', [this.getStatus()], (error) => {
      this.#appendDiagnostic(`[updater] status observer failed: ${asErrorMessage(error).slice(0, 1_000)}`)
    })
  }

  #appendDiagnostic(line) {
    try {
      const result = this.log(line)
      if (result && typeof result.catch === 'function') void result.catch(() => {})
    } catch {
      // Diagnostics are best-effort and never own update lifecycle progress.
    }
  }

  #recordAttemptCadence(method, ...argumentsList) {
    // Cadence writes are best effort and never delay an updater transition.
    const attempt = this.updateAttempt
    if (attempt) void this.#schedule(method, attempt.channel, ...argumentsList, attempt.attemptId)
  }

  async #schedule(method, ...argumentsList) {
    try {
      const action = this.scheduleStore?.[method]
      if (typeof action !== 'function') return undefined
      return await action.apply(this.scheduleStore, argumentsList)
    } catch (error) {
      if (!this.#lifetime?.signal.aborted) {
        this.#appendDiagnostic(`[updater] update schedule ${method} failed: ${error instanceof Error ? error.name : 'unknown'}`)
      }
      return undefined
    }
  }

  #setProgress(value) {
    if (value !== -1 && this.#lifetime?.signal.aborted) return
    try {
      const window = this.getWindow?.()
      if (window && !window.isDestroyed?.()) window.setProgressBar?.(value)
    } catch (error) {
      this.#appendDiagnostic(`[updater] taskbar progress failed: ${asErrorMessage(error).slice(0, 1_000)}`)
    }
  }

}

export async function targetVolumeUpdaterCache(installDirectory) {
  const cache = `${installDirectory}.dsh-desktop-updates`
  try {
    const info = await lstat(cache)
    if (info.isDirectory() && (await realpath(cache)).toLowerCase() === cache.toLowerCase()) return cache
  } catch { /* Installations without a usable sibling use the stock update cache. */ }
  return undefined
}

export async function loadElectronAutoUpdater(app, { configuration, updateProxy, log } = {}) {
  const electronUpdater = await import('electron-updater')
  let updater
  if (process.platform === 'win32' && app?.isPackaged) {
    const baseCachePath = await targetVolumeUpdaterCache(dirname(app.getPath('exe')))
    if (baseCachePath) {
      const NsisUpdater = electronUpdater.NsisUpdater ?? electronUpdater.default?.NsisUpdater
      const require = createRequire(import.meta.url)
      const { ElectronHttpExecutor } = require('electron-updater/out/electronHttpExecutor')
      updater = new NsisUpdater(undefined, {
        baseCachePath,
        isPackaged: true,
        appUpdateConfigPath: join(process.resourcesPath || dirname(app.getPath('exe')), 'app-update.yml'),
        get version() { return app.getVersion() },
        get name() { return app.getName() },
        get userDataPath() { return app.getPath('userData') },
        whenReady: () => app.whenReady(),
        quit: () => app.quit(),
        relaunch: () => app.relaunch(),
        onQuit: handler => app.once('quit', (_, exitCode) => handler(exitCode)),
      })
      updater.httpExecutor = new ElectronHttpExecutor((authInfo, callback) => {
        updater.emit('login', authInfo, callback)
      })
      if (typeof updater.httpExecutor?.request !== 'function') {
        throw new Error('Windows updater httpExecutor did not initialize properly')
      }
    }
  }
  updater ??= electronUpdater.autoUpdater || electronUpdater.default?.autoUpdater
  if (updateProxy !== undefined) {
    await applyElectronProxyConfiguration(updater.netSession, updateProxy, { scope: 'update', log })
  }
  if (configuration) {
    const { configureDesktopReleaseProvider } = await import('./desktop-github-updates.mjs')
    configureDesktopReleaseProvider(updater, configuration)
  }
  return updater
}
