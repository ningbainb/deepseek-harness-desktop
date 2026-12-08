import { setTimeout as delay } from 'node:timers/promises'

export async function expandSidebarTools(page) {
  const toggle = page.locator('[data-dsh-tools-toggle]')
  if (await toggle.count() && await toggle.getAttribute('aria-expanded') === 'false') {
    await toggle.click()
  }
}

function inspectRuntimeShell() {
  const state = selector => {
    const element = document.querySelector(selector)
    if (!element) return null
    const { width, height } = element.getBoundingClientRect()
    const { display, visibility, opacity } = getComputedStyle(element)
    return { children: element.childElementCount, width, height, display, visibility, opacity,
      inert: element.hasAttribute('inert'), hidden: element.hasAttribute('hidden'), collapsed: element.hasAttribute('data-sidebar-collapsed') }
  }
  return {
    runtimeDocument: location.protocol === 'dsh-runtime:' && location.hostname === 'app',
    readyState: document.readyState, documentVisibility: document.visibilityState,
    viewport: { width: innerWidth, height: innerHeight }, bodyChildren: document.body?.childElementCount ?? 0,
    mainPreload: Boolean(globalThis.dshDesktop), transportPreload: Boolean(globalThis.dshDesktopTransport),
    bridgeInstalled: Boolean(globalThis.__DSH_TRANSPORT__), boot: state('[data-dsh-boot]'), root: state('#root'),
    frame: state('[data-dsh-frame]'), sidebar: state('[data-pane="sidebar"]'), nativeSidebar: state('[class*="sidebarCol"]'),
    dockEntry: state('[data-dsh-extension-dock-entry]'), dockFallback: state('[data-dsh-dock-entry]'),
    dialog: state('[role="dialog"], dialog[open]'),
  }
}

export async function sampleRuntimeShell(page) {
  if (!page) return null
  const deadline = new AbortController()
  try {
    const expired = delay(2_000, null, { signal: deadline.signal, ref: false }).catch(() => null)
    return await Promise.race([page.evaluate(inspectRuntimeShell), expired])
  } catch { return null }
  finally { deadline.abort() }
}

export async function waitForNativeSidebar(page, { timeout }) {
  const deadline = performance.now() + timeout
  const remaining = () => {
    const milliseconds = Math.ceil(deadline - performance.now())
    if (milliseconds <= 0) throw new Error('Timed out waiting for the native sidebar')
    return milliseconds
  }

  const sidebar = page.locator('[data-pane="sidebar"]')
  const expand = page.getByRole('button', { name: /^(打开侧边栏|Open sidebar)$/u }).filter({ visible: true }).first()
  // A collapsed drawer starts hidden even when its native opener is ready.
  await sidebar.filter({ visible: true }).or(expand).first().waitFor({ state: 'visible', timeout: remaining() })
  if (await expand.isVisible()) await expand.click({ timeout: remaining() })
  await sidebar.waitFor({ state: 'visible', timeout: remaining() })
}
