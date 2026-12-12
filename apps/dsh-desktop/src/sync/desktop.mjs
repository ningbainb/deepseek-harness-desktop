import { realpath } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import {
  DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_HEADER,
  ENCRYPTED_SYNC_SCOPE_PATH,
  isDesktopWorkspaceFileOpenToken,
} from '@ningbainb/dsh-desktop-compat/workspace-file-open-policy'
import { DESKTOP_SURFACES } from '../desktop-contract.mjs'
import { DESKTOP_PROFILE_NAME } from '../desktop-profile-identity.mjs'
import { desktopRuntimeEndpoint, desktopRuntimeOrigin } from '../runtime-origin.mjs'
import { isRecord, SyncError } from './envelope.mjs'
import { EncryptedSyncService } from './service.mjs'

const OPEN = 'desktop:encrypted-sync-open'
const SUBMIT = 'desktop:encrypted-sync-submit'
const DOCUMENT = new URL('./dialog.html', import.meta.url)
const PRELOAD = fileURLToPath(new URL('./dialog-preload.cjs', import.meta.url))
const OWNER = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/u
const PLAY_SCOPE = /^[a-f0-9]{64}$/u

const unavailable = () => new SyncError('owner-unavailable', 'The owner Desktop conversation is unavailable.')

async function loadAuthority({ runtime, sessionId }) {
  const endpoint = desktopRuntimeEndpoint(ENCRYPTED_SYNC_SCOPE_PATH, runtime.status.url, { loopbackOnly: true })
  const token = runtime.getWorkspaceFileOpenToken()
  if (!isDesktopWorkspaceFileOpenToken(token)) throw unavailable()
  const res = await runtime.fetch(endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5_000),
    headers: { 'content-type': 'application/json', [DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_HEADER]: token },
    body: JSON.stringify({ sessionId }),
  })
  if (!res?.ok) throw unavailable()
  const data = await res.json()
  if (data?.ok !== true || typeof data.owner !== 'string' || !OWNER.test(data.owner)
    || (data.workspaceId !== undefined && (typeof data.workspaceId !== 'string' || !ID.test(data.workspaceId)))
    || (data.playScope !== undefined && (typeof data.playScope !== 'string' || !PLAY_SCOPE.test(data.playScope)))) throw unavailable()
  return data
}

function errorResult(error) {
  return error instanceof SyncError
    ? { status: 'error', code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) }
    : { status: 'error', code: 'unavailable', message: 'Encrypted backup is unavailable.' }
}

function consentOptions({ operation, url, counts }, locale) {
  const chinese = locale?.startsWith('zh')
  const backup = operation === 'backup'
  const count = chinese
    ? '记忆 ' + counts.memory + '，当前会话剧本 ' + counts.plays + '，私人小应用 ' + counts.apps + '。'
    : 'Memory: ' + counts.memory + ' · Conversation scripts: ' + counts.plays + ' · Private apps: ' + counts.apps
  const change = backup
    ? (chinese ? '将在该地址创建一个加密文件。已有文件会保留。' : 'This creates an encrypted file at this address. An existing file is kept.')
    : (chinese ? '只添加适用于当前范围的新记录，保留现有记录。' : 'This adds new records that match the current scope and keeps existing records.')
  return {
    type: 'question', buttons: chinese ? ['取消', '继续'] : ['Cancel', 'Continue'], defaultId: 0, cancelId: 0,
    message: chinese ? (backup ? '创建加密备份？' : '恢复此加密备份？') : (backup ? 'Create encrypted backup?' : 'Restore encrypted backup?'),
    detail: url + '\n\n' + count + '\n' + change,
  }
}

export function registerDesktopEncryptedSync({ ipcMain, BrowserWindow, dialog, surfaces, mainWindow, getRuntime, getHome, getLocale }) {
  let active
  let opening = false
  let disposed = false
  function currentContext(event, sessionId) {
    surfaces.assert(event.sender, DESKTOP_SURFACES.MAIN)
    if (event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame
      || typeof sessionId !== 'string' || !ID.test(sessionId)) throw unavailable()
    const runtime = getRuntime()
    const status = runtime?.status
    const profile = runtime?.profileName
    const origin = desktopRuntimeOrigin(status?.url, { loopbackOnly: true })
    if (profile !== DESKTOP_PROFILE_NAME || status?.state !== 'ready' || !origin
      || desktopRuntimeOrigin(event.senderFrame.url, { loopbackOnly: true }) !== origin) throw unavailable()
    const home = getHome()
    return { runtime, pid: status.pid, url: status.url, profile, home, origin, sessionId,
      sender: event.sender, frame: event.senderFrame }
  }

  function bindingIsCurrent(binding) {
    if (disposed || binding.sender.isDestroyed() || binding.sender.mainFrame !== binding.frame) return false
    const runtime = getRuntime()
    const status = runtime?.status
    return runtime === binding.runtime && runtime.profileName === binding.profile
      && status?.state === 'ready' && status.pid === binding.pid && status.url === binding.url
      && getHome() === binding.home
      && desktopRuntimeOrigin(binding.frame.url, { loopbackOnly: true }) === binding.origin
  }

  ipcMain.handle(OPEN, async (event, sessionId) => {
    if (active || opening) {
      if (active?.binding.sender === event.sender && !active.window.isDestroyed()) active.window.focus()
      return false
    }
    opening = true
    try {
      const binding = currentContext(event, sessionId)
      const canonicalHome = await realpath(binding.home)
      if (!bindingIsCurrent(binding)) return false
      const authority = await loadAuthority(binding)
      if (!bindingIsCurrent(binding)) return false
      const window = new BrowserWindow({
        parent: mainWindow, modal: true, show: false, width: 548, height: 705, minWidth: 480, minHeight: 580,
        title: getLocale?.().startsWith('zh') ? '加密备份与恢复' : 'Encrypted backup and restore',
        webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false, spellcheck: false },
      })
      const release = surfaces.register(window.webContents, DESKTOP_SURFACES.ENCRYPTED_SYNC)
      active = { binding, authority, canonicalHome, window, busy: false }
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      window.webContents.on('will-navigate', event => event.preventDefault())
      window.webContents.on('will-attach-webview', event => event.preventDefault())
      window.on('close', event => { if (active?.window === window && active.busy) event.preventDefault() })
      window.once('closed', () => { release(); if (active?.window === window) active = undefined })
      try {
        await window.loadFile(fileURLToPath(DOCUMENT))
        if (active?.window !== window || !bindingIsCurrent(binding)) throw unavailable()
        window.show()
        return true
      } catch {
        if (!window.isDestroyed()) window.destroy()
        return false
      }
    } catch {
      return false
    } finally {
      opening = false
    }
  })

  ipcMain.handle(SUBMIT, async (event, payload) => {
    const state = active
    try {
      surfaces.assert(event.sender, DESKTOP_SURFACES.ENCRYPTED_SYNC)
      if (!state || state.window.webContents !== event.sender || event.senderFrame !== event.sender.mainFrame
        || event.senderFrame.url !== DOCUMENT.href) throw unavailable()
      if (state.busy) throw new SyncError('busy', 'Another backup or restore is in progress.')
      if (!isRecord(payload) || !['backup', 'restore'].includes(payload.operation)
        || Object.keys(payload).some(key => !['operation', 'destination', 'credentials', 'passphrase'].includes(key))) {
        throw new SyncError('invalid-request', 'Choose a valid backup or restore operation.')
      }
    } catch (error) {
      return errorResult(error)
    }

    state.busy = true
    const { binding, authority, canonicalHome } = state
    function alive() {
      return active === state && !state.window.isDestroyed() && bindingIsCurrent(binding)
    }
    async function assertOwner() {
      if (!alive() || await realpath(getHome()) !== canonicalHome || !alive()) throw unavailable()
      const current = await loadAuthority(binding)
      if (!alive() || current.owner !== authority.owner || current.playScope !== authority.playScope
        || current.workspaceId !== authority.workspaceId) throw unavailable()
    }
    let stores
    try {
      await assertOwner()
      const { makeDesktopSyncStores } = await import('./stores.mjs')
      stores = makeDesktopSyncStores({
        home: canonicalHome, profile: binding.profile, sessionId: binding.sessionId,
        owner: authority.owner, playScope: authority.playScope, workspaceId: authority.workspaceId, assertOwner, alive,
      })
      const sync = new EncryptedSyncService({
        stores,
        request: async (url, options) => { await assertOwner(); return fetch(url, options) },
        confirm: async intent => {
          await assertOwner()
          const { response } = await dialog.showMessageBox(state.window, consentOptions(intent, getLocale?.()))
          if (response !== 1) return false
          await assertOwner()
          return true
        },
      })
      return await sync[payload.operation](payload)
    } catch (error) {
      return errorResult(error)
    } finally {
      await stores?.close()
      state.busy = false
    }
  })

  return () => {
    if (disposed) return
    disposed = true
    ipcMain.removeHandler(OPEN)
    ipcMain.removeHandler(SUBMIT)
    active?.window.destroy()
  }
}
