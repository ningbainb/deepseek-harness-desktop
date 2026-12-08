export async function expandSidebarTools(page) {
  const toggle = page.locator('[data-dsh-tools-toggle]')
  if (await toggle.count() && await toggle.getAttribute('aria-expanded') === 'false') {
    await toggle.click()
  }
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
