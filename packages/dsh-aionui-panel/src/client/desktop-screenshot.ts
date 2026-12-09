import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { compressImageFileToFit } from './drag/file-drag.ts'
import type { AionUiPanelKey } from './locales.ts'

export type ScreenshotEvent = {
  requestId: string
  bindingToken?: string
} & (
  | { phase: 'start' | 'cancel' }
  | { phase: 'capture'; bytes: Uint8Array }
  | { phase: 'error'; message?: string }
)

export interface ScreenshotShortcutState {
  shortcut?: string
  registered?: boolean
}

export interface ScreenshotBridge {
  startScreenshotSelection(bindingToken: string): Promise<boolean>
  onScreenshotSelection(listener: (event: ScreenshotEvent) => true | undefined): () => void
  getScreenshotShortcut?(): Promise<ScreenshotShortcutState>
  onScreenshotShortcutChanged?(listener: (state: ScreenshotShortcutState) => void): () => void
  shellContext?: { platform?: string }
}

export interface ScreenshotTarget {
  sessionId: SessionId
  generation: object
  canAttach(): boolean
  attach(file: File): boolean
  notify(message: AionUiPanelKey): void
}

interface ComposerOptions {
  current(): ScreenshotTarget | undefined
  subscribe(listener: () => void): () => void
  prepare?(file: File, signal: AbortSignal): Promise<File>
  token?(): string
}

const maxBytes = 8 * 1024 * 1024
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10]

export function getScreenshotBridge(): ScreenshotBridge | undefined {
  const bridge = (globalThis as { dshDesktop?: Partial<ScreenshotBridge> }).dshDesktop
  if (typeof bridge?.startScreenshotSelection === 'function' && typeof bridge.onScreenshotSelection === 'function') {
    return bridge as ScreenshotBridge
  }
}

function sameTarget(left?: ScreenshotTarget, right?: ScreenshotTarget): boolean {
  return left !== undefined && right !== undefined
    && left.sessionId === right.sessionId && left.generation === right.generation
}

export function bindScreenshotComposer(bridge: ScreenshotBridge, options: ComposerOptions) {
  interface Selection {
    requestId: string
    bindingToken?: string
    target: ScreenshotTarget
    abort: AbortController
    processing: boolean
  }
  let selection: Selection | undefined
  let intent: { target: ScreenshotTarget; token: string; expires: number } | undefined
  let disposed = false
  const prepare = options.prepare ?? ((file, signal) => compressImageFileToFit(file, undefined, undefined, { signal }))

  function cancelSelection() {
    const active = selection
    selection = undefined
    active?.abort.abort()
  }

  const unsubscribe = options.subscribe(() => {
    const target = options.current()
    if (intent && !sameTarget(intent.target, target)) intent = undefined
    if (selection && !sameTarget(selection.target, target)) cancelSelection()
  })

  async function attachCapture(active: Selection, bytes: Uint8Array) {
    const { target, abort } = active
    try {
      const file = new File([new Uint8Array(bytes)], 'screenshot.png', { type: 'image/png' })
      const prepared = await prepare(file, abort.signal)
      if (abort.signal.aborted || selection !== active || !sameTarget(target, options.current())) return
      if (!target.canAttach() || !target.attach(prepared)) target.notify('screenshot.attachFailed')
    } catch {
      if (!abort.signal.aborted && sameTarget(target, options.current())) target.notify('screenshot.failed')
    } finally {
      if (selection === active) cancelSelection()
    }
  }

  const removeListener = bridge.onScreenshotSelection(event => {
    if (disposed) return
    const target = options.current()
    if (event.phase === 'start') {
      if (!target || selection || !target.canAttach()) return
      if (event.bindingToken !== undefined) {
        if (!intent || intent.expires <= Date.now() || intent.token !== event.bindingToken || !sameTarget(intent.target, target)) return
        intent = undefined
      }
      selection = {
        requestId: event.requestId, bindingToken: event.bindingToken,
        target, abort: new AbortController(), processing: false,
      }
      return true
    }
    const active = selection
    if (!active || active.requestId !== event.requestId || active.bindingToken !== event.bindingToken
      || !sameTarget(active.target, target)) return
    if (event.phase === 'cancel' || event.phase === 'error') {
      cancelSelection()
      if (event.phase === 'error') {
        active.target.notify(event.message === 'image-too-large' ? 'screenshot.tooLarge' : 'screenshot.failed')
      }
      return
    }
    if (event.phase !== 'capture' || active.processing) return
    const bytes = event.bytes
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxBytes || bytes.byteLength <= pngSignature.length
      || !pngSignature.every((value, index) => bytes[index] === value)) {
      cancelSelection()
      active.target.notify('screenshot.failed')
      return
    }
    active.processing = true
    void attachCapture(active, bytes)
  })

  return {
    async start(sessionId: SessionId) {
      const target = options.current()
      if (disposed || !target || target.sessionId !== sessionId || selection) return
      if (!target.canAttach()) {
        target.notify('screenshot.attachFailed')
        return
      }
      if (intent && intent.expires > Date.now()) return
      const token = options.token?.() ?? crypto.randomUUID()
      intent = { target, token, expires: Date.now() + 3000 }
      let accepted = false
      try { accepted = await bridge.startScreenshotSelection(token) } catch { /* Use the same feedback as a refused start. */ }
      if (!accepted && intent?.token === token) {
        intent = undefined
        if (!disposed && sameTarget(options.current(), target)) target.notify('screenshot.failed')
      }
    },
    dispose() {
      disposed = true
      intent = undefined
      cancelSelection()
      unsubscribe()
      removeListener()
    },
  }
}
