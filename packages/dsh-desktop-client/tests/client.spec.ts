import { describe, expect, it, vi } from 'vitest'

import {
  createDesktopClient,
  DESKTOP_CLIENT_API_VERSION,
  runDeepLink,
  taskDeepLink,
} from '../src/index.js'

describe('Desktop Client SDK v1', () => {
  it('advertises the additive Dock API release', () => {
    expect(DESKTOP_CLIENT_API_VERSION).toBe('1.2.0')
  })

  it('lists only valid search destinations and opens one target without passing search text to Desktop', async () => {
    const item = { key: 'memory', title: '记忆', english: 'Memory', aliases: '知识库' }
    const bridge = {
      getContract: async () => ({ apiVersion: '1.5.0', surface: 'main', capabilities: ['extensions.open'] }),
      listDockDestinations: vi.fn(async () => [{ ...item, debug: true }, {}, { ...item, key: '#invalid' }, null]),
      openExtensionDock: vi.fn(async () => ({ opened: true })),
    }
    const client = createDesktopClient({ globalObject: { dshDesktop: bridge } })
    expect(await client.listDockDestinations()).toEqual([item])
    expect(bridge.listDockDestinations).toHaveBeenCalledWith()
    expect(await client.openDesktopSurface('extensions', { destination: item.key })).toBe(true)
    expect(bridge.openExtensionDock).toHaveBeenCalledExactlyOnceWith({ destination: 'memory' })
    await expect(client.openDesktopSurface('extensions', { destination: 'memory', tab: 'skills' })).rejects.toThrow()
    await expect(client.openDesktopSurface('extensions', { destination: '#invalid' })).rejects.toThrow()
    expect(bridge.openExtensionDock).toHaveBeenCalledTimes(1)
  })

  it('is a quiet unavailable facade in ordinary DSH web', async () => {
    const client = createDesktopClient({ globalObject: {} })
    expect(await client.getDesktopInfo()).toEqual({ available: false, reason: 'unavailable' })
    expect(await client.getContract()).toEqual({ available: false, reason: 'unavailable' })
    expect(await client.getRuntimeStatus()).toEqual({ available: false, reason: 'unavailable' })
    expect(await client.showNotification({ category: 'task', id: 'task:ordinary-web', title: 'Done', body: 'No desktop' })).toEqual({ available: false, reason: 'unavailable' })
    expect(await client.openDesktopSurface('extensions')).toBe(false)
    expect(await client.listDockDestinations()).toEqual([])
    expect(await client.getDockEntryState()).toEqual({ available: false, reason: 'unavailable' })
    expect(await client.dismissDockNudge('close')).toBe(false)
    expect(await client.openWorkspaceFile({ root: '/workspace', path: 'README.md' })).toEqual({ available: false, reason: 'unavailable' })
    expect(await client.getLocalLanGatewayStatus()).toEqual({ available: false, reason: 'unavailable' })
    expect(client.subscribeRuntimeStatus(() => {})).not.toThrow()
  })

  it('uses a narrow typed contract without exposing the preload bridge', async () => {
    const onStatus = vi.fn()
    const onDeepLink = vi.fn()
    const bridge = {
      getInfo: vi.fn(async () => ({ appId: 'desktop', productName: 'Desktop', version: '2.7.0', platform: 'win32' })),
      getContract: vi.fn(async () => ({ apiVersion: '1.5.0', surface: 'main', capabilities: ['notifications.show', 'workspace-files.open', 'extensions.open', 'updates.read', 'lan-gateway.manage'] })),
      getStatus: vi.fn(async () => ({
        state: 'ready',
        restartAttempt: 0,
        background: { enabled: true, trayAvailable: true, closeBehavior: 'minimize-to-tray' },
      })),
      onStatus: vi.fn((listener) => { listener({ state: 'ready', restartAttempt: 0 }); return () => {} }),
      onDeepLink: vi.fn((listener) => { listener({ href: 'dsh://task/task-1' }); return () => {} }),
      showNotification: vi.fn(async () => ({ shown: true })),
      toolAction: vi.fn(async () => true),
      getDockEntryState: vi.fn(async () => ({ available: true, showNudge: true })),
      dismissDockNudge: vi.fn(async () => ({ dismissed: true })),
      openExtensionDock: vi.fn(async () => ({ opened: true })),
      helpAction: vi.fn(async () => true),
      openWorkspaceFile: vi.fn(async () => ({ opened: true })),
      getLanGatewayStatus: vi.fn(async () => ({ state: 'stopped', enabled: false, port: 43126, availableAddresses: ['192.168.1.8'] })),
      configureLanGateway: vi.fn(async request => ({ state: request.enabled ? 'running' : 'stopped', enabled: request.enabled, address: request.address, port: request.port, availableAddresses: ['192.168.1.8'], ...(request.enabled ? { url: `http://${request.address}:${String(request.port)}` } : {}) })),
    }
    const client = createDesktopClient({ globalObject: { dshDesktop: bridge } })
    expect(await client.getDesktopInfo()).toMatchObject({ version: '2.7.0' })
    expect(await client.hasCapability('workspace-files.open')).toBe(true)
    expect(await client.hasCapability('workspace-files.open', 2)).toBe(false)
    expect(await client.getRuntimeStatus()).toMatchObject({
      state: 'ready',
      background: { enabled: true, trayAvailable: true, closeBehavior: 'minimize-to-tray' },
    })
    client.subscribeRuntimeStatus(onStatus)
    client.subscribeDeepLinks(onDeepLink)
    expect(onStatus).toHaveBeenCalledWith({ state: 'ready', restartAttempt: 0 })
    expect(onDeepLink).toHaveBeenCalledWith('dsh://task/task-1')
    expect(await client.showNotification({ category: 'run', id: 'run:1', title: 'Done', body: 'Run complete' })).toEqual({ shown: true })
    expect(await client.openDesktopSurface('extensions')).toBe(true)
    expect(await client.openDesktopSurface('extensions', { setting: 'value-mode' })).toBe(true)
    expect(await client.openDesktopSurface('extensions', { setting: 'models' })).toBe(true)
    expect(await client.openDesktopSurface('extensions', { setting: 'usage' })).toBe(true)
    expect(await client.openDesktopSurface('extensions', { tab: 'plugins' })).toBe(true)
    expect(await client.openDesktopSurface('extensions', { tab: 'market' })).toBe(true)
    expect(await client.openDesktopSurface('extensions', { tab: 'skills' })).toBe(true)
    expect(await client.getDockEntryState()).toEqual({ available: true, showNudge: true })
    expect(await client.dismissDockNudge('escape')).toBe(true)
    expect(await client.openDesktopSurface('updates')).toBe(true)
    expect(await client.openWorkspaceFile({ root: 'C:/work', path: 'src/main.ts' })).toEqual({ opened: true })
    expect(bridge.openWorkspaceFile).toHaveBeenCalledWith({ root: 'C:/work', path: 'src/main.ts' })
    expect(await client.getLocalLanGatewayStatus()).toEqual({ state: 'stopped', enabled: false, port: 43126, availableAddresses: ['192.168.1.8'] })
    expect(await client.configureLocalLanGateway({ enabled: true, address: '192.168.1.8', port: 43126 })).toEqual({
      state: 'running', enabled: true, address: '192.168.1.8', port: 43126, availableAddresses: ['192.168.1.8'], url: 'http://192.168.1.8:43126',
    })
    expect(bridge.openExtensionDock).toHaveBeenNthCalledWith(1, undefined)
    expect(bridge.openExtensionDock).toHaveBeenNthCalledWith(2, { setting: 'value-mode' })
    expect(bridge.openExtensionDock).toHaveBeenNthCalledWith(3, { setting: 'models' })
    expect(bridge.openExtensionDock).toHaveBeenNthCalledWith(5, { tab: 'plugins' })
    expect(bridge.openExtensionDock).toHaveBeenNthCalledWith(6, { tab: 'market' })
    expect(bridge.openExtensionDock).toHaveBeenNthCalledWith(7, { tab: 'skills' })
    expect(await client.openDesktopSurface('extensions', { tab: 'work-packs' })).toBe(true)
    expect(bridge.openExtensionDock).toHaveBeenNthCalledWith(8, { tab: 'work-packs' })
    await expect(client.openDesktopSurface('extensions', { setting: 'plugins' as never })).rejects.toMatchObject({ code: 'desktop-invalid-argument' })
    await expect(client.openDesktopSurface('extensions', { tab: 'settings' as never })).rejects.toMatchObject({ code: 'desktop-invalid-argument' })
    expect(bridge.dismissDockNudge).toHaveBeenCalledWith('escape')
    expect('bridge' in client).toBe(false)
  })

  it('rejects file traversal before invoking the Desktop bridge', async () => {
    const openWorkspaceFile = vi.fn(async () => ({ opened: true }))
    const client = createDesktopClient({ globalObject: { dshDesktop: { openWorkspaceFile } } })
    await expect(client.openWorkspaceFile({ root: '/work', path: '../secret.txt' })).rejects.toMatchObject({ code: 'desktop-invalid-argument' })
    expect(openWorkspaceFile).not.toHaveBeenCalled()
  })

  it('routes native plugin settings by exact package owner and rejects malformed combinations', async () => {
    const openExtensionDock = vi.fn(async () => ({ opened: true }))
    const client = createDesktopClient({ globalObject: { dshDesktop: {
      getContract: async () => ({ apiVersion: '1.2.0', surface: 'main', capabilities: ['extensions.open'] }),
      openExtensionDock,
    } } })
    expect(await client.openDesktopSurface('extensions', { setting: 'plugin-options', plugin: '@local/dsh-prompt-pilot' })).toBe(true)
    expect(openExtensionDock).toHaveBeenCalledWith({ setting: 'plugin-options', plugin: '@local/dsh-prompt-pilot' })
    expect(await client.openDesktopSurface('extensions', { setting: 'prompt-customizer' })).toBe(true)
    expect(openExtensionDock).toHaveBeenCalledWith({ setting: 'prompt-customizer' })
    for (const options of [{ plugin: 'search' }, { setting: 'usage', plugin: 'search' }, { setting: 'prompt-customizer', plugin: 'search' }, { setting: 'plugin-options', plugin: '../other' }, { setting: 'plugin-options', plugin: 'https://example.com' }]) {
      await expect(client.openDesktopSurface('extensions', options as never)).rejects.toMatchObject({ code: 'desktop-invalid-argument' })
    }
    expect(openExtensionDock).toHaveBeenCalledTimes(2)
  })

  it('hands plugin install sources to the Desktop only after capability checks', async () => {
    const requestPluginInstall = vi.fn(async () => ({ accepted: true }))
    const client = createDesktopClient({
      globalObject: {
        dshDesktop: {
          getContract: async () => ({ apiVersion: '1.3.0', surface: 'main', capabilities: ['plugins.install.request'] }),
          requestPluginInstall,
        },
      },
    })
    expect(await client.requestPluginInstall({ source: 'dshmarket' })).toEqual({ accepted: true })
    expect(requestPluginInstall).toHaveBeenCalledWith('dshmarket')
    await expect(client.requestPluginInstall({ source: '' })).rejects.toMatchObject({ code: 'desktop-invalid-argument' })
    await expect(client.requestPluginInstall({ source: 42 as unknown as string })).rejects.toMatchObject({ code: 'desktop-invalid-argument' })
    expect(requestPluginInstall).toHaveBeenCalledTimes(1)
  })

  it('reports plugin install requests as unavailable without the capability or bridge', async () => {
    const requestPluginInstall = vi.fn(async () => ({ accepted: true }))
    const denied = createDesktopClient({
      globalObject: {
        dshDesktop: {
          getContract: async () => ({ apiVersion: '1.3.0', surface: 'main', capabilities: [] }),
          requestPluginInstall,
        },
      },
    })
    expect(await denied.requestPluginInstall({ source: 'dshmarket' })).toEqual({ available: false, reason: 'unavailable' })
    expect(requestPluginInstall).not.toHaveBeenCalled()
    const noBridge = createDesktopClient({ globalObject: { dshDesktop: {} } })
    expect(await noBridge.requestPluginInstall({ source: 'dshmarket' })).toEqual({ available: false, reason: 'unavailable' })
  })

  it('creates safe task and run deep links', () => {
    expect(taskDeepLink('task-1')).toBe('dsh-community://task/task-1')
    expect(runDeepLink('run-1')).toBe('dsh-community://run/run-1')
    for (const value of ['../task', 'task?query', 'task/child', 'Task-1', '']) {
      expect(() => taskDeepLink(value)).toThrow(/safe Desktop identifier|non-empty/u)
      expect(() => runDeepLink(value)).toThrow(/safe Desktop identifier|non-empty/u)
    }
  })

  it('uses advertised Contract capabilities before invoking optional Desktop bridges', async () => {
    const bridge = {
      getContract: vi.fn(async () => ({ apiVersion: '1.2.0', surface: 'main', capabilities: [] })),
      showNotification: vi.fn(async () => ({ shown: true })),
      toolAction: vi.fn(async () => true),
      getDockEntryState: vi.fn(async () => ({ available: true, showNudge: true })),
      dismissDockNudge: vi.fn(async () => ({ dismissed: true })),
      openExtensionDock: vi.fn(async () => ({ opened: true })),
      helpAction: vi.fn(async () => true),
      openWorkspaceFile: vi.fn(async () => ({ opened: true })),
    }
    const client = createDesktopClient({ globalObject: { dshDesktop: bridge } })
    expect(await client.showNotification({ category: 'task', id: 'task-1', title: 'Done', body: 'No bridge call' })).toEqual({ available: false, reason: 'unavailable' })
    expect(await client.openDesktopSurface('extensions')).toBe(false)
    expect(await client.getDockEntryState()).toEqual({ available: false, reason: 'unavailable' })
    expect(await client.dismissDockNudge('close')).toBe(false)
    expect(await client.openDesktopSurface('updates')).toBe(false)
    expect(await client.openWorkspaceFile({ root: 'C:/work', path: 'README.md' })).toEqual({ available: false, reason: 'unavailable' })
    expect(bridge.showNotification).not.toHaveBeenCalled()
    expect(bridge.toolAction).not.toHaveBeenCalled()
    expect(bridge.getDockEntryState).not.toHaveBeenCalled()
    expect(bridge.dismissDockNudge).not.toHaveBeenCalled()
    expect(bridge.openExtensionDock).not.toHaveBeenCalled()
    expect(bridge.helpAction).not.toHaveBeenCalled()
    expect(bridge.openWorkspaceFile).not.toHaveBeenCalled()
  })

  it('ignores malformed optional runtime snapshots instead of casting them into the public Contract', async () => {
    const client = createDesktopClient({
      globalObject: {
        dshDesktop: {
          getContract: async () => ({
            apiVersion: '1.2.0', surface: 'main', capabilities: [],
            runtime: { providerId: 'provider', upstreamVersion: '0.1.0', supportStatus: 'not-a-status', capabilities: [] },
          }),
        },
      },
    })
    expect(await client.getContract()).toEqual({ apiVersion: '1.2.0', surface: 'main', capabilities: [] })
  })
})
