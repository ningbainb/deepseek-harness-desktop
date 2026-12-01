import assert from 'node:assert/strict'

export function inspectSkinCaption() {
  const root = document.getElementById('root').getBoundingClientRect()
  const bars = [...document.body.children].filter(element => element.hasAttribute('data-skin-chrome')).flatMap(element => {
    const style = getComputedStyle(element)
    const box = element.getBoundingClientRect()
    return style.position === 'fixed' && style.display !== 'none' && style.visibility !== 'hidden' && box.height > 0
      ? [{ kind: element.getAttribute('data-skin-chrome'), top: box.top, bottom: box.bottom }] : []
  })
  const sheets = [...document.querySelectorAll('link[rel="stylesheet"]')]
    .filter(link => /^\/api\/skin-center\/v2\/skins\/[^/]+\/(?:stylesheet|patches)$/u.test(new URL(link.href).pathname))
    .map(link => [...link.sheet?.cssRules ?? []].find(rule => rule instanceof CSSLayerBlockRule)?.name ?? null)
  return {
    root: { top: root.top, bottom: root.bottom }, bars, viewport: innerHeight, sheets,
    overflow: document.documentElement.scrollWidth > innerWidth + 1,
    topInset: getComputedStyle(document.documentElement).getPropertyValue('--dsh-desktop-skin-top-inset').trim(),
  }
}

export function assertSkinCaption(geometry, id) {
  assert.ok(geometry.root.top >= 32 - 1, `${id}: ${JSON.stringify(geometry)}`)
  assert.ok(geometry.root.bottom <= geometry.viewport + 1, `${id}: ${JSON.stringify(geometry)}`)
  assert.equal(geometry.overflow, false, `${id}: horizontal overflow`)
  for (const bar of geometry.bars) {
    if (bar.kind === 'titlebar') {
      assert.ok(bar.top >= 32 - 1, `${id}: skin caption under Desktop caption`)
      assert.ok(geometry.root.top >= bar.bottom - 1, `${id}: skin caption covers root ${JSON.stringify(geometry)}`)
    }
    if (bar.kind === 'statusbar') assert.ok(geometry.root.bottom <= bar.top + 1, `${id}: status bar covers root`)
  }
  if (id === null) {
    assert.equal(geometry.topInset, '0px', 'removing a skin retracts its caption reservation')
    assert.deepEqual(geometry.sheets, [], 'Official view does not retain a skin stylesheet')
  } else {
    assert.ok(geometry.sheets.length > 0 && geometry.sheets.every(layer => layer === 'dsh-skin'),
      `${id}: every V2 stylesheet must live in the skin layer`)
  }
}
