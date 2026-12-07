const { contextBridge, ipcRenderer } = require('electron')

const streamListeners = new Set()
const pendingFrames = []
ipcRenderer.on('desktop:runtime-stream-frame', (_event, frame) => {
  if (streamListeners.size === 0) {
    pendingFrames.push(frame)
    return
  }
  for (const listener of [...streamListeners]) {
    try { listener(frame) } catch {}
  }
})

const progressListeners = new Set()
const promptCustomizerProgressListeners = new Set()
ipcRenderer.on('dock-settings:prompt-customizer-progress', (_event, progress) => {
  for (const listener of [...promptCustomizerProgressListeners]) {
    try { listener(progress) } catch {}
  }
})
ipcRenderer.on('dock-settings:agent-team-progress', (_event, progress) => {
  for (const listener of [...progressListeners]) {
    try { listener(progress) } catch {}
  }
})

const controlProgressListeners = new Set()
ipcRenderer.on('dock-settings:control-center-progress', (_event, progress) => {
  for (const listener of [...controlProgressListeners]) {
    try { listener(progress) } catch {}
  }
})

contextBridge.exposeInMainWorld('dshDesktopTransport', Object.freeze({
  settleRelayBrowser: (receipt) => ipcRenderer.invoke('desktop:relay-browser-settle', receipt),
  openExternalUrl: (url) => ipcRenderer.invoke('desktop:external-url-open', url),
  openRuntimeStream: (endpoint, payload) => ipcRenderer.invoke('desktop:runtime-stream-open', { endpoint, payload, flowControl: true }),
  acknowledgeRuntimeStream: (id, sequence) => ipcRenderer.invoke('desktop:runtime-stream-ack', id, sequence),
  writeRuntimeStream: (id, value) => ipcRenderer.invoke('desktop:runtime-stream-write', id, value),
  endRuntimeStream: (id) => ipcRenderer.invoke('desktop:runtime-stream-end', id),
  cancelRuntimeStream: (id) => {
    for (let index = pendingFrames.length - 1; index >= 0; index--) {
      if (pendingFrames[index].id === id) pendingFrames.splice(index, 1)
    }
    return ipcRenderer.invoke('desktop:runtime-stream-cancel', id)
  },
  onRuntimeStream: (listener) => {
    if (typeof listener !== 'function') throw new TypeError('runtime stream listener must be a function')
    streamListeners.add(listener)
    if (streamListeners.size === 1 && pendingFrames.length > 0) {
      for (const frame of pendingFrames.splice(0)) {
        try { listener(frame) } catch {}
      }
    }
    return () => streamListeners.delete(listener)
  },
}))

contextBridge.exposeInMainWorld('dshDockSettings', Object.freeze({
  getGrowthShortcutPinned: () => ipcRenderer.invoke('desktop:growth-shortcut-get'),
  setGrowthShortcutPinned: pinned => ipcRenderer.invoke('desktop:growth-shortcut-set', pinned),
  onGrowthShortcutChanged: (callback) => {
    if (typeof callback !== 'function') throw new TypeError('growth shortcut change callback must be a function')
    const listener = () => callback()
    ipcRenderer.on('desktop:growth-shortcut-changed', listener)
    return () => ipcRenderer.removeListener('desktop:growth-shortcut-changed', listener)
  },
  getPromptCustomizerStatus: () => ipcRenderer.invoke('dock-settings:prompt-customizer-status'),
  setPromptCustomizerEnabled: (enabled) => ipcRenderer.invoke('dock-settings:prompt-customizer-set', enabled),
  onPromptCustomizerProgress: (listener) => {
    if (typeof listener !== 'function') throw new TypeError('P2 progress listener must be a function')
    promptCustomizerProgressListeners.add(listener)
    return () => promptCustomizerProgressListeners.delete(listener)
  },
  recordBaiAcquisitionEvent: (outcome, detail) => ipcRenderer.invoke('dock-settings:bai-acquisition-event', { outcome, detail }),
  getAgentTeamStatus: () => ipcRenderer.invoke('dock-settings:agent-team-status'),
  setAgentTeamEnabled: (enabled) => ipcRenderer.invoke('dock-settings:agent-team-set', enabled),
  onAgentTeamProgress: (listener) => {
    if (typeof listener !== 'function') throw new TypeError('Agent Team progress listener must be a function')
    progressListeners.add(listener)
    return () => progressListeners.delete(listener)
  },
  getControlCenterState: () => ipcRenderer.invoke('dock-settings:control-center-state'),
  getAgentShellPolicy: () => ipcRenderer.invoke('dock-settings:agent-shell-policy-get'),
  setAgentShellPolicy: (mode) => ipcRenderer.invoke('dock-settings:agent-shell-policy-set', mode),
  setBrowserUseEnabled: (enabled, provider) => ipcRenderer.invoke('dock-settings:browser-use-set', enabled, provider),
  setComputerUseEnabled: (enabled, provider) => ipcRenderer.invoke('dock-settings:computer-use-set', enabled, provider),
  onControlCenterProgress: (listener) => {
    if (typeof listener !== 'function') throw new TypeError('Smart Control progress listener must be a function')
    controlProgressListeners.add(listener)
    return () => controlProgressListeners.delete(listener)
  },
  testControlProvider: (kind) => ipcRenderer.invoke('dock-settings:control-provider-test', kind),
  openControlPermissionSettings: (kind) => ipcRenderer.invoke('dock-settings:control-permission-open', kind),
}))
