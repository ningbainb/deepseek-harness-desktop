const { contextBridge, ipcRenderer } = require('electron')

if (process.isMainFrame && location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('encryptedSync', Object.freeze({
    submit: (request) => navigator.userActivation?.isActive
      ? ipcRenderer.invoke('desktop:encrypted-sync-submit', request)
      : Promise.resolve({ status: 'cancelled' }),
  }))
}
