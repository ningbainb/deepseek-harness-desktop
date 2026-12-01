import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  collectProtectedSkinDeclarations, scanSkinLayoutCss, unlistedSkinDeclarations,
} from './verify-skin-layout-css.mjs'

test('the CSS parser protects native footer and chrome layout while allowing ordinary skin styling', () => {
  const css = `
    /* Choices inside a negation do not target a native element. */
    :not(#root), [data-pane="sidebar"] .icon { display: none; }
    #root { color: red; }
    :where([data-slot="sidebar.footer.action"], [data-skin-chrome="statusbar"]) { padding: 2px; }
    .game { padding: 2px !important; }
    [data-shell-bottom] { overflow: var(--overflow); }
    #dsh-desktop-window-chrome { pointer-events: none; }
    html { --dsh-desktop-skin-top-inset: 52px; }
  `
  const findings = collectProtectedSkinDeclarations(css, 'fixture.css')
  assert.deepEqual(findings.map(({ property, important }) => ({ property, important })), [
    { property: 'padding', important: false },
    { property: 'padding', important: true },
    { property: 'overflow', important: false },
    { property: 'pointer-events', important: false },
    { property: '--dsh-desktop-skin-top-inset', important: false },
  ])
})

test('history pins the parsed selector, declaration, at-rule context and permitted count', () => {
  const parse = css => collectProtectedSkinDeclarations(css, 'fixture.css')
  const rule = '#root { display: none !important; }'
  const baseline = parse(rule).map(({ fingerprint }) => fingerprint)
  assert.deepEqual(unlistedSkinDeclarations(parse(`/* whitespace */\n#root {\n display:none!important;\n}`), baseline), [])
  assert.deepEqual(unlistedSkinDeclarations(parse(''), baseline), [])
  for (const css of [`${rule}${rule}`, '#root { display: grid !important; }',
    '@media (width > 10px) { #root { display: none !important; } }',
    '.wrapper #root { display: none !important; }']) {
    assert.equal(unlistedSkinDeclarations(parse(css), baseline).length, 1, css)
  }
})

test('nested declarations inherit the target only when the native element is the subject', () => {
  const findings = collectProtectedSkinDeclarations(`
    [data-pane="sidebar"] {
      & > .child { display: none; }
      &.collapsed { width: 0; }
      @media (width > 10px) { overflow: auto; }
      padding: 4px;
    }
  `, 'fixture.css')
  assert.deepEqual(findings.map(({ property }) => property), ['width', 'overflow', 'padding'])
  assert.equal(new Set(findings.map(({ fingerprint }) => fingerprint)).size, 3)
})

test('canonical V2 styles stay within the reviewed historical allowlist', () => {
  const baseline = JSON.parse(readFileSync(new URL('./skin-layout-css-baseline.json', import.meta.url), 'utf8'))
  assert.equal(baseline.schemaVersion, 1)
  assert.ok(baseline.files['miku/patches.css'].length > 0)
  const found = scanSkinLayoutCss()
  assert.ok(found.size >= 15)
  for (const [filename, findings] of found) {
    assert.deepEqual(unlistedSkinDeclarations(findings, baseline.files[filename]), [], filename)
  }
})
