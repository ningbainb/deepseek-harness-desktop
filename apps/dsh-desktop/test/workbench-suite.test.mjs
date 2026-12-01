import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { setImmediate as tick } from 'node:timers/promises'
import test from 'node:test'

const { JSDOM } = createRequire(new URL('../../../packages/dsh-web-ui-settings/package.json', import.meta.url))('jsdom')
const html = await readFile(new URL('../src/ui/extensions.html', import.meta.url), 'utf8')

test('the Dock can browse bundled modules without loading their implementations or changing activation', async () => {
  const dom = new JSDOM(html)
  try {
    const panel = dom.window.document.querySelector('#plugins-home #workbench-suite')
    assert.ok(panel, 'the existing plugin home should expose the suite')
    const { bindWorkbenchSuite } = await import('../src/ui/workbench-suite.mjs')
    let reads = 0
    const opened = []
    bindWorkbenchSuite(panel, {
      language: 'en-US',
      nativeEntry: member => member.name.endsWith('/dsh-ssh') ? { settings: { tool: 'ssh' } } : undefined,
      configure: target => opened.push(target),
      load: async () => {
        reads++
        return { integrationAuthor: 'ningbainb', members: [
          { name: '@ningbainb/dsh-live-stats', role: 'feature', displayName: 'Live stats', license: 'Apache-2.0' },
          { name: '@ningbainb/dsh-ssh', role: 'feature', displayName: { en: 'SSH hosts', zh: 'SSH 主机' }, license: 'MIT', originalAuthor: 'fixture contributor' },
        ] }
      },
    })
    assert.equal(reads, 0)
    for (let i = 0; i < 2; i++) {
      panel.open = true
      panel.dispatchEvent(new dom.window.Event('toggle'))
      await tick()
      const select = panel.querySelector('select')
      assert.equal(select.options.length, 2)
      select.value = '@ningbainb/dsh-ssh'
      select.dispatchEvent(new dom.window.Event('change'))
      assert.match(panel.textContent, /SSH hosts/)
      assert.match(panel.querySelector(':scope > summary').textContent, /Suite author · ningbainb/)
      assert.match(panel.querySelector('output small').textContent, /fixture contributor/)
      assert.match(panel.querySelector('output').textContent, /@ningbainb\/dsh-ssh.*MIT/s)
      const why = panel.querySelector('details')
      assert.equal(why?.open, false, 'show an explanation only when requested')
      assert.match(why.textContent, /Open Installed/)
      assert.match(why.textContent, /Live statistics are on by default on new installations/)
      const open = panel.querySelector('output button')
      assert.equal(open.textContent, 'Open tool')
      open.click()
      assert.match(panel.textContent, /opt in|choose|permission/i)
      panel.open = false
    }
    assert.equal(reads, 1)
    assert.deepEqual(opened, [{ tool: 'ssh' }, { tool: 'ssh' }])
  } finally { dom.window.close() }
})

test('suite catalog failures are retryable and user-provided markup stays text', async () => {
  const dom = new JSDOM(html)
  try {
    const panel = dom.window.document.querySelector('#workbench-suite')
    assert.ok(panel)
    const { bindWorkbenchSuite } = await import('../src/ui/workbench-suite.mjs')
    let reads = 0
    bindWorkbenchSuite(panel, { language: 'zh-CN', load: async () => {
      if (!reads++) throw new Error('read failed')
      return { members: [{ name: '@scope/test', displayName: '<script>name</script>', description: '<img src=x>', role: 'feature', license: 'MIT' }] }
    } })
    panel.open = true
    panel.dispatchEvent(new dom.window.Event('toggle'))
    await tick()
    assert.match(panel.textContent, /重试/)
    panel.querySelector('button').click()
    await tick()
    assert.equal(panel.querySelectorAll('script, img').length, 0)
    assert.equal(panel.querySelector('option').textContent, '<script>name</script>')
    assert.match(panel.querySelector('details').textContent, /“已安装”里可以查看和切换/)
    assert.match(panel.querySelector('details').textContent, /新装默认开启实时统计/)
  } finally { dom.window.close() }
})
