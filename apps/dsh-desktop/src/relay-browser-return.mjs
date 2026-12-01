import { createHash } from 'node:crypto'

/** One handoff per Desktop process. Only the window that opened it can return. */
export function createRelayBrowserReturn(readConnection, lifetimeMs = 300_000) {
  let pending
  let timer
  const clear = () => {
    clearTimeout(timer)
    pending = undefined
  }
  return {
    opened(href, frame, window) {
      if (!window) return
      const url = new URL(href)
      if (url.origin !== 'https://api.1521003.xyz' || url.pathname !== '/dsh-desktop-connect.html' || url.search) return
      const params = new URLSearchParams(url.hash.slice(1))
      const state = params.get('state') ?? ''
      const port = params.get('port') ?? ''
      if (params.size !== 2 || !/^[a-f0-9]{64}$/.test(state) || !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) return
      clear()
      pending = { frame, window, receipt: createHash('sha256').update(state).digest('hex'), checking: false }
      timer = setTimeout(clear, lifetimeMs)
      timer.unref()
    },
    async settle(frame, receipt) {
      const attempt = pending
      if (!attempt || attempt.frame !== frame) return false
      if (receipt === undefined) { clear(); return false }
      if (attempt.checking || receipt !== attempt.receipt) return false
      attempt.checking = true
      try {
        // Confirm the local Host committed this attempt, even if a renderer
        // constructs an authorization-shaped URL and its fingerprint itself.
        const connection = await readConnection()
        if (pending !== attempt || connection?.phase !== 'connected' || connection.returnReceipt !== receipt) return false
        clear()
        if (attempt.window.isDestroyed()) return false
        if (attempt.window.isMinimized()) attempt.window.restore()
        attempt.window.show()
        attempt.window.focus()
        return true
      } catch { return false }
      finally { attempt.checking = false }
    },
  }
}
