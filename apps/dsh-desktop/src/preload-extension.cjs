const { contextBridge, ipcRenderer } = require('electron')

// Sandboxed Electron preloads cannot require sibling files. Keep the shared
// read-only bridge duplicated here while retaining a separate capability set.
function createSubscription(channel, label) {
  return (callback) => {
    if (typeof callback !== 'function') throw new TypeError(`${label} callback must be a function`)
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
  }
}

const baseApi = {
  getContract: () => ipcRenderer.invoke('desktop:contract'),
  getInfo: () => ipcRenderer.invoke('desktop:info'),
  getStatus: () => ipcRenderer.invoke('desktop:status'),
  setWindowChromeTheme: (theme) => ipcRenderer.invoke('desktop:window-chrome-theme', theme),
  showNotification: (notification) => ipcRenderer.invoke('desktop:notification-show', notification),
  onStatus: createSubscription('desktop:status', 'status'),
}

const api = Object.freeze({
  selectDockSetting: (id, plugin) => ipcRenderer.invoke('extensions:settings-select', id, plugin),
  openNativePage: (destination) => ipcRenderer.invoke('extensions:native-page-open', destination),
  openDesktopTool: (tool) => ipcRenderer.invoke('extensions:tool-open', tool),
  ...baseApi,
  listExtensions: () => ipcRenderer.invoke('extensions:list'),
  getWorkbenchSuite: () => ipcRenderer.invoke('extensions:workbench-suite'),
  checkPluginUpdates: () => ipcRenderer.invoke('extensions:plugin-check'),
  installPlugin: (spec, allowUnknown = false, fullAccess = false, allowIncompatible = false) => ipcRenderer.invoke('extensions:plugin-install', { spec, allowUnknown, fullAccess, allowIncompatible }),
  installPluginBatch: (specs, allowUnknown = false) => ipcRenderer.invoke('extensions:plugin-install-batch', { specs, allowUnknown }),
  updatePlugin: (name, allowUnknown = false, allowIncompatible = false) => ipcRenderer.invoke('extensions:plugin-update', { name, allowUnknown, allowIncompatible }),
  removePlugin: (name) => ipcRenderer.invoke('extensions:plugin-remove', name),
  openPluginSettings: (name) => ipcRenderer.invoke('extensions:plugin-settings-open', name),
  setPluginEnabled: (name, enabled) => ipcRenderer.invoke('extensions:plugin-enable', { name, enabled }),
  getPluginRecoveryState: () => ipcRenderer.invoke('extensions:recovery-state'),
  restoreDisabledPlugins: () => ipcRenderer.invoke('extensions:recovery-restore-all'),
  restorePluginSnapshot: (id) => ipcRenderer.invoke('extensions:recovery-restore', id),
  getLegacyPluginRestoreState: () => ipcRenderer.invoke('extensions:legacy-plugin-restore-state'),
  restoreLegacyGitPlugin: (id) => ipcRenderer.invoke('extensions:legacy-plugin-restore-git', id),
  revokeFullUserTrust: () => ipcRenderer.invoke('extensions:full-user-trust-revoke'),
  exportPluginDiagnostics: () => ipcRenderer.invoke('extensions:diagnostics-export'),
  copyText: (text) => ipcRenderer.invoke('extensions:clipboard-write', text),
  runNetworkDiagnostics: () => ipcRenderer.invoke('extensions:network-diagnostics'),
  openCommunityPlugin: (id) => ipcRenderer.invoke('extensions:community-open', id),
  listCommunityMarket: (force = false, source = 'community') => ipcRenderer.invoke('extensions:market-list', force, source),
  installMarketPlugin: (id, allowIncompatible = false) => ipcRenderer.invoke('extensions:market-install', { id, allowIncompatible }),
  importSkill: source => ipcRenderer.invoke('extensions:skill-import', source),
  getSkillMarketStatus: () => ipcRenderer.invoke('extensions:skill-market-status'),
  activateSkillMarket: (expectedRevision) => ipcRenderer.invoke('extensions:skill-market-activate', { expectedRevision }),
  openSkill: (id) => ipcRenderer.invoke('extensions:skill-open', id),
  openSkillRoot: () => ipcRenderer.invoke('extensions:skill-root'),
  getScreenshotShortcut: () => ipcRenderer.invoke('extensions:screenshot-shortcut-get'),
  setScreenshotShortcut: (shortcut) => ipcRenderer.invoke('extensions:screenshot-shortcut-set', shortcut),
  setScreenshotShortcutRecording: (recording) => ipcRenderer.invoke('extensions:screenshot-shortcut-recording', recording),
  openProfileDirectory: () => ipcRenderer.invoke('extensions:profile-dir-open'),
  openLogs: () => ipcRenderer.invoke('extensions:logs-open'),
  previewProfileReset: () => ipcRenderer.invoke('extensions:profile-reset-preview'),
  startDragFile: (filePath) => ipcRenderer.invoke('desktop:drag-file', filePath),
  resetProfile: (request) => ipcRenderer.invoke('extensions:profile-reset', request),
  openConversationImport: () => ipcRenderer.invoke('desktop:conversation-import-open'),
  getQqBotStatus: () => ipcRenderer.invoke('extensions:qqbot-status'),
  startQqBotBinding: () => ipcRenderer.invoke('extensions:qqbot-bind'),
  cancelQqBotBinding: () => ipcRenderer.invoke('extensions:qqbot-cancel'),
  unbindQqBot: () => ipcRenderer.invoke('extensions:qqbot-unbind'),
  statusDataMigration: () => ipcRenderer.invoke('extensions:data-migration-status'),
  chooseDataMigration: () => ipcRenderer.invoke('extensions:data-migration-choose'),
  preflightDataMigration: () => ipcRenderer.invoke('extensions:data-migration-preflight'),
  executeDataMigration: () => ipcRenderer.invoke('extensions:data-migration-execute'),
  restartRuntime: () => ipcRenderer.invoke('extensions:runtime-restart'),
  exportPreset: (format) => ipcRenderer.invoke('extensions:preset-export', format),
  selectPreset: () => ipcRenderer.invoke('extensions:preset-select'),
  importPreset: (request) => ipcRenderer.invoke('extensions:preset-import', request),
  listBundledWorkPacks: () => ipcRenderer.invoke('extensions:work-packs-list'),
  importBundledWorkPack: (id) => ipcRenderer.invoke('extensions:work-pack-import', id),
  previewWebProfileMigration: () => ipcRenderer.invoke('extensions:migration-preview'),
  applyWebProfileMigration: (request) => ipcRenderer.invoke('extensions:migration-apply', request),
  onQqBotEvent: createSubscription('extensions:qqbot-event', 'QQ Bot'),
  onExtensionProgress: createSubscription('extensions:operation-progress', 'extension progress'),
  onExtensionNavigate: createSubscription('extensions:navigate', 'extension navigation'),
  onPresetPreview: createSubscription('extensions:preset-preview', 'preset preview'),
  onPluginInstallPrefill: createSubscription('extensions:plugin-install-prefill', 'plugin install prefill'),
  onScreenshotShortcutChanged: createSubscription('extensions:screenshot-shortcut-changed', 'screenshot shortcut'),
})

contextBridge.exposeInMainWorld('dshDesktop', api)
