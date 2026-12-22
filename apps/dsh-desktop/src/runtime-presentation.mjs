/** Fence asynchronous UI work across quit, failed quit, and update recovery. */
export function createRuntimePresentationGuard() {
  let active = true
  let generation = 0
  let load = 0
  const setActive = value => {
    if (active === value) return
    active = value
    generation += 1
  }
  return Object.freeze({
    get active() { return active },
    suspend: () => setActive(false),
    resume: () => setActive(true),
    beginLoad() {
      const live = this.capture()
      const id = ++load
      return () => id === load && live()
    },
    capture() {
      const allowed = active
      const captured = generation
      return () => allowed && active && captured === generation
    },
  })
}

// This function runs in the renderer. Keep it independent of main-process state.
function observeRoot(timeoutMs) {
  const mounted = () => Boolean(document.querySelector(
    '[data-pane], [data-dsh-frame], [data-dsh-dock-settings], [class*="sidebarCol"], [class*="centerCol"], [data-slot="root"] > *',
  ))
  if (mounted()) return true
  return new Promise(resolve => {
    const finish = ready => {
      observer.disconnect()
      clearTimeout(timer)
      resolve(ready)
    }
    const observer = new MutationObserver(() => {
      if (mounted()) finish(true)
    })
    observer.observe(document, {
      subtree: true, childList: true,
      attributeFilter: ['class', 'data-pane', 'data-dsh-frame', 'data-dsh-dock-settings', 'data-slot'],
    })
    const timer = setTimeout(() => finish(mounted()), timeoutMs)
  })
}

export async function waitForRuntimeRoot(webContents, timeoutMs = 4_500) {
  // A hidden or stalled renderer can throttle its own timers. Keep the
  // retry deadline in the main process as well.
  let timer
  try {
    return await Promise.race([
      webContents.executeJavaScript(`(${observeRoot})(${JSON.stringify(timeoutMs)})`).catch(() => false),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), timeoutMs) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
