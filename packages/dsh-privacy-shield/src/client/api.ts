import { useSyncExternalStore } from 'react'
import { privacyRoute, type PolicyPatch, type PrivacyMutation, type PrivacyState, type SelfCheck } from '../core/types.ts'

const listeners = new Set<() => void>()
let state: PrivacyState | undefined
let unavailable = false
let revision = 0
let reading = false
let pendingWrites = 0
let timer: ReturnType<typeof setInterval> | undefined

// The owner-only policy service is never registered on an HTTP listener.
function hasDesktopPipe() {
  return typeof window !== 'undefined' && window.location.protocol === 'dsh-runtime:' && window.location.host === 'app'
}

function publish() { for (const notify of listeners) notify() }

export async function privacyRequest<T>(action: string, method = 'GET', body?: unknown): Promise<T> {
  if (!hasDesktopPipe()) throw new Error('privacy-request-unavailable')
  const response = await fetch(privacyRoute + '/' + action, {
    method, credentials: 'same-origin', cache: 'no-store',
    headers: { 'x-dsh-privacy-shield': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) throw new Error('privacy-request-failed')
  return await response.json() as T
}

export async function refresh() {
  // The runtime can expose a change before the desktop has acknowledged it.
  if (reading || pendingWrites || document.hidden) return
  reading = true
  const expected = revision
  try {
    const next = await privacyRequest<PrivacyState>('state')
    if (expected === revision) { state = next; unavailable = false; publish() }
  } catch {
    if (expected === revision) { unavailable = true; state = undefined; publish() }
  } finally { reading = false }
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  if (listeners.size === 1 && hasDesktopPipe()) {
    void refresh()
    timer = setInterval(() => { void refresh() }, 3000)
    document.addEventListener('visibilitychange', refresh)
  }
  return () => {
    listeners.delete(fn)
    if (!listeners.size) {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }
}

export function usePrivacyState() {
  const current = useSyncExternalStore(subscribe, () => state)
  const failed = useSyncExternalStore(subscribe, () => unavailable)
  return { state: current, unavailable: failed || !hasDesktopPipe() }
}

let writeTail = Promise.resolve()
export function changePrivacy(action: PrivacyMutation, patch?: PolicyPatch): Promise<void> {
  revision++
  pendingWrites++
  const pending = writeTail.then(async () => {
    try {
      const next = await privacyRequest<PrivacyState>(action, action === 'config' ? 'PUT' : 'POST', patch)
      state = next
      unavailable = false
    } finally { pendingWrites--; publish() }
  })
  writeTail = pending.catch(() => {})
  return pending
}

export function runSelfCheck() { return privacyRequest<SelfCheck>('self-check', 'POST') }
