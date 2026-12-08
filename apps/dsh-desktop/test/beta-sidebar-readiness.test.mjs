import assert from 'node:assert/strict'
import test from 'node:test'
import { waitForNativeSidebar } from '../scripts/sidebar-tools-fixture.mjs'

function sidebarFixture({ collapsed = false, expands = true } = {}) {
  let visible = !collapsed
  let now = 0
  const clicks = []
  const waits = []

  function locator(isVisible, name) {
    return {
      filter({ visible }) {
        assert.equal(visible, true)
        return this
      },
      first() { return this },
      or: other => locator(() => isVisible() || other.isVisible(), 'sidebar or opener'),
      isVisible,
      async waitFor(options) {
        waits.push([name, options])
        now += 1_000
        if (!isVisible()) throw new Error(`${name} never became visible`)
      },
    }
  }

  const page = {
    locator(selector) {
      assert.equal(selector, '[data-pane="sidebar"]')
      return locator(() => visible, 'sidebar')
    },
    getByRole(role, { name }) {
      assert.equal(role, 'button')
      assert.equal(name.test('Open sidebar'), true)
      return {
        ...locator(() => !visible, 'opener'),
        async click(options) {
          if (visible) throw new Error('opener is not visible')
          clicks.push(options)
          now += 500
          if (expands) visible = true
        },
      }
    },
  }
  return { page, waits, clicks, now: () => now }
}

test('a collapsed native sidebar opens by normal click before the final visible wait', async context => {
  const fixture = sidebarFixture({ collapsed: true })
  context.mock.method(performance, 'now', fixture.now)

  await waitForNativeSidebar(fixture.page, { timeout: 600_000 })

  assert.deepEqual(fixture.waits, [
    ['sidebar or opener', { state: 'visible', timeout: 600_000 }],
    ['sidebar', { state: 'visible', timeout: 598_500 }],
  ])
  assert.deepEqual(fixture.clicks, [{ timeout: 599_000 }])
})

test('an already visible native sidebar needs no click', async context => {
  const fixture = sidebarFixture()
  context.mock.method(performance, 'now', fixture.now)

  await waitForNativeSidebar(fixture.page, { timeout: 600_000 })

  assert.deepEqual(fixture.clicks, [])
  assert.equal(fixture.waits.at(-1)[0], 'sidebar')
})

test('a visible opener cannot substitute for the final visible sidebar assertion', async context => {
  const fixture = sidebarFixture({ collapsed: true, expands: false })
  context.mock.method(performance, 'now', fixture.now)

  await assert.rejects(waitForNativeSidebar(fixture.page, { timeout: 600_000 }), /sidebar never became visible/u)
  assert.equal(fixture.clicks.length, 1)
})
