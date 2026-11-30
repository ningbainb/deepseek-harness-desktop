import { BRIDGE_SYNC_PENDING, type WinControlSettings } from '../core/settings.ts'

export interface MirrorStatus {
  id: string
  label: string
  indexUrl: string
  official: boolean
  ok: boolean
  indexMs?: number
  downloadMs?: number
  bytes?: number
  speedBps?: number
  version?: string
  error?: string
}

export interface InstallerState {
  state: 'idle' | 'probing' | 'installing' | 'succeeded' | 'failed' | 'cancelled'
  version: string
  currentMirror?: string
  message?: string
  error?: string
  executable?: string
  logs: string[]
  mirrors: MirrorStatus[]
}

export interface WinControlStateResponse {
  platform: string
  pinnedVersion: string
  installedVersions: Array<{ version: string; executable: string; installedAt: string | null; mirror: string | null }>
  bridgedToolCount: number
  bridgedTools: string[]
  sessionGranted: boolean
  settings: WinControlSettings
  installer: InstallerState
  mirrors: MirrorStatus[]
}

type SavedSettings = { settings: WinControlSettings; problems: string[] }

export class BridgeSyncPendingError extends Error {
  constructor(readonly saved: SavedSettings, readonly linkedProfile: boolean, readonly backupFile?: string) { super(BRIDGE_SYNC_PENDING) }
}

const HEADERS = {
  'content-type': 'application/json',
  'x-dsh-win-control': '1',
} as const

async function callApi<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/dsh-win-control${path}`, {
    cache: 'no-store',
    ...init,
    headers: {
      ...HEADERS,
      ...(init?.headers ?? {}),
    },
  })
  if (!response.ok) {
    if (path === '/settings' && response.status === 500) {
      const receipt = await response.json().catch(() => null)
      if (receipt?.error === BRIDGE_SYNC_PENDING && receipt.settings?.bridge && receipt.settings?.plugin && Array.isArray(receipt.problems)) {
        const backupFile = receipt.reason === 'profile-backup-retained' && typeof receipt.backupFile === 'string' ? receipt.backupFile : undefined
        throw new BridgeSyncPendingError({ settings: receipt.settings, problems: receipt.problems }, receipt.reason === 'profile-link-unavailable', backupFile)
      }
    }
    throw new Error(`win-control request failed (${response.status})`)
  }
  return response.json() as Promise<T>
}

export function fetchWinControlState(sessionId?: string | null): Promise<WinControlStateResponse> {
  const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
  return callApi<WinControlStateResponse>(`/state${query}`, { method: 'GET' })
}

export function setSessionWinControlGrant(sessionId: string, enabled: boolean): Promise<{ sessionId: string; enabled: boolean }> {
  return callApi('/grant', {
    method: 'POST',
    body: JSON.stringify({ sessionId, enabled }),
  })
}

export function saveWinControlSettings(settings: WinControlSettings): Promise<SavedSettings> {
  return callApi('/settings', {
    method: 'POST',
    body: JSON.stringify(settings),
  })
}

export function probeWinControlMirrors(): Promise<{ mirrors: MirrorStatus[] }> {
  return callApi('/mirrors/probe', { method: 'POST', body: '{}' })
}

export function startWinControlInstall(): Promise<{ installer: InstallerState }> {
  return callApi('/install', { method: 'POST', body: '{}' })
}

export function cancelWinControlInstall(): Promise<{ installer: InstallerState }> {
  return callApi('/install/cancel', { method: 'POST', body: '{}' })
}

export function runWinControlDoctor(): Promise<{ report: string; bridgedCount: number }> {
  return callApi('/doctor', { method: 'POST', body: '{}' })
}
