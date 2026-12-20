import { REQUEST_HEADER, ROUTE_PREFIX, type FastOpsSettings } from '../core/settings.ts'

export interface FastOpsStateResponse {
  settings: FastOpsSettings
  astAvailable: boolean
  counters: {
    toolCalls?: number
    batchCalls: number
    filesReadInBatches: number
    cacheSpills: number
    toolsActivated: number
    astCalls: number
    denoiseTokensSaved: number
    spillTokensSaved?: number
  }
  cache: {
    totalRefs: number
    totalBytes: number
    totalItems: number
    hits?: number
    misses?: number
    hitRate?: number | null
    ttlEvictions?: number
    capacityEvictions?: number
  }
}

const HEADERS = {
  'content-type': 'application/json',
  [REQUEST_HEADER]: '1',
} as const

async function callApi<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${ROUTE_PREFIX}${path}`, {
    cache: 'no-store',
    ...init,
    headers: {
      ...HEADERS,
      ...(init?.headers ?? {}),
    },
  })
  if (!response.ok) throw new Error(`nbfast request failed (${response.status})`)
  return response.json() as Promise<T>
}

export function fetchFastOpsState(): Promise<FastOpsStateResponse> {
  return callApi<FastOpsStateResponse>('/state', { method: 'GET' })
}

export function saveFastOpsSettings(settings: FastOpsSettings): Promise<{ settings: FastOpsSettings; problems: string[] }> {
  return callApi('/settings', {
    method: 'POST',
    body: JSON.stringify(settings),
  })
}

export function reclaimFastOpsCache(): Promise<{ reclaimed: number; cache: FastOpsStateResponse['cache'] }> {
  return callApi('/cache/reclaim', { method: 'POST', body: '{}' })
}
