import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { getReleaseGuide } from '../src/release-guide.mjs'

/** Exercise the same release guide with the system keyboard and native topic chooser. */
export async function verifyReleaseGuideNavigation({ page, guide, screenshots, sample, keyboard = false }) {
  const toggle = guide.locator('.dsh-rg-all-toggle')
  const highlights = guide.locator('.dsh-rg-grid')
  const changes = guide.locator('.dsh-rg-changes')
  const jump = guide.locator('select.dsh-rg-jump')
  await toggle.waitFor({ state: 'visible' })
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  const countLabel = (await toggle.innerText()).match(/\d+/u)
  assert.ok(countLabel, 'The control must tell readers how many updates they can browse')
  await toggle.focus()
  await page.keyboard.press('Enter')
  await changes.waitFor({ state: 'visible' })
  await jump.waitFor({ state: 'visible' })
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  assert.equal(await highlights.isVisible(), false)
  const topics = await changes.locator('section[data-topic]').evaluateAll(sections => sections.map(section => ({
    id: section.dataset.topic, title: section.querySelector('h3')?.textContent?.trim(),
    entries: [...section.querySelectorAll('ul > li')].map(item => ({
      id: item.dataset.change, title: item.querySelector('strong')?.textContent, description: item.querySelector('p')?.textContent,
    })),
  })))
  const expected = getReleaseGuide(await guide.getAttribute('data-version'))[await guide.getAttribute('lang')].groups
  assert.deepEqual(topics, expected.map(({ id, title, entries }) => ({
    id, title, entries: entries.map(change => ({ id: change.id, title: change.title, description: change.description })),
  })), 'Every shipped change must be readable in the native dialog')
  const ids = topics.map(topic => topic.id)
  assert.ok(topics.length > 1 && new Set(ids).size === topics.length, 'Each release topic must be separately addressable')
  assert.ok(topics.every(topic => topic.id && topic.title && topic.entries.length
    && topic.entries.every(entry => entry.id && entry.title && entry.description)))
  const count = topics.reduce((total, topic) => total + topic.entries.length, 0)
  assert.equal(count, Number(countLabel[0]), 'The advertised count must equal the rendered changes')
  assert.ok(count > 4, 'The full release history goes beyond the four highlights')
  const namedOptions = await jump.locator('option').evaluateAll(options => options
    .filter(option => option.value).map(option => ({ id: option.value, text: option.textContent.trim() })))
  assert.deepEqual(namedOptions.map(option => option.id), ids)
  assert.ok(namedOptions.every((option, index) => option.text.includes(topics[index].title)))
  if (keyboard) {
    await changes.focus()
    assert.equal(await changes.evaluate(node => node === document.activeElement), true, 'The long list must accept keyboard navigation')
    await page.keyboard.press('Home')
    await page.waitForFunction(node => node.scrollTop <= 1, await changes.elementHandle())
    await page.keyboard.press('ArrowDown')
    await page.waitForFunction(node => node.scrollTop > 0, await changes.elementHandle())
    // Wait for the native arrow-key scroll animation before exercising a
    // separate selection. Otherwise the previous key can still shift the view.
    await changes.evaluate(node => new Promise((done, reject) => {
      let previous = node.scrollTop
      let stableFrames = 0
      const deadline = performance.now() + 5_000
      function frame() {
        stableFrames = node.scrollTop === previous ? stableFrames + 1 : 0
        previous = node.scrollTop
        if (stableFrames >= 3) done()
        else if (performance.now() >= deadline) reject(new Error('The native release notes list kept scrolling'))
        else requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    }))
  }
  const sampleGeometry = () => changes.evaluate(node => {
    const panel = node.closest('[role="dialog"]')
    const footer = panel.querySelector('.dsh-rg-primary').getBoundingClientRect()
    const bounds = panel.getBoundingClientRect()
    return {
      overflowX: Math.max(node.scrollWidth - node.clientWidth, panel.scrollWidth - panel.clientWidth),
      scrollTop: node.scrollTop,
      footerInside: footer.bottom <= innerHeight + 1 && footer.top >= 0,
      fits: bounds.top >= 0 && bounds.left >= 0 && bounds.right <= innerWidth + 1 && bounds.bottom <= innerHeight + 1,
    }
  })
  const first = await sampleGeometry()
  assert.ok(first.fits && first.footerInside && first.overflowX <= 1, JSON.stringify(first))
  await jump.focus()
  await jump.selectOption(ids.at(-1))
  await page.waitForFunction(node => {
    const last = node.querySelector('section[data-topic]:last-of-type h3')?.getBoundingClientRect()
    const bounds = node.getBoundingClientRect()
    return last && last.top >= bounds.top - 1 && last.top < bounds.bottom && node.scrollTop > 0
  }, await changes.elementHandle())
  const last = await sampleGeometry()
  assert.ok(last.fits && last.footerInside && last.overflowX <= 1, JSON.stringify(last))
  if (screenshots) await page.screenshot({ path: resolve(screenshots, 'release-guide-all-' + sample + '.png') })
  await toggle.click()
  await highlights.waitFor({ state: 'visible' })
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(await changes.isVisible(), false)
  assert.equal(await jump.isVisible(), false)
  return { sample, count, topics: topics.map(topic => topic.title), keyboard, first, last }
}
