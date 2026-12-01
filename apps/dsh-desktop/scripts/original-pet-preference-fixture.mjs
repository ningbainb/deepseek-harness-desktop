const KEY = 'dsh-release-plugin-adapter.dafeiyu-visible'

/** Establish the legacy-pet scenario only in the caller's isolated test profile. */
export async function useOriginalPetForTest(page) {
  await page.waitForFunction(() => document.documentElement.hasAttribute('data-desktop-dafeiyu-visible'))
  const location = new URL(page.url())
  const previous = await page.evaluate(key => localStorage.getItem(key), KEY)
  const select = (target, value) => target.evaluate(({ key, value }) => {
    const oldValue = localStorage.getItem(key)
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
    window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue: value, storageArea: localStorage }))
  }, { key: KEY, value })
  await select(page, 'false')
  await page.locator('.dfy-root').waitFor({ state: 'detached' })
  return async (replacement) => {
    const candidates = [replacement, page, ...page.context().pages()]
    const target = candidates.find(candidate => {
      if (!candidate || candidate.isClosed()) return false
      try {
        const current = new URL(candidate.url())
        return current.protocol === location.protocol && current.host === location.host
      } catch { return false }
    })
    if (target) await select(target, previous)
  }
}
