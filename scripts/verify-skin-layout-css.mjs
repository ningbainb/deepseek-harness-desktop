import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { transform } from 'lightningcss'

const assetsRoot = fileURLToPath(new URL('../apps/dsh-desktop/build/skin-center-v2-assets/', import.meta.url))
const baselineUrl = new URL('./skin-layout-css-baseline.json', import.meta.url)
const surfaceIds = new Set(['root', 'dsh-desktop-window-chrome'])
const surfaceAttributes = new Map([
  ['data-dsh-frame', null],
  ['data-shell-bottom', null],
  ['data-dsh-desktop-window-chrome', null],
  ['data-pane', ['sidebar']],
  ['data-slot', ['sidebar.footer.action', 'sidebar.settings']],
  ['data-skin-chrome', ['titlebar', 'statusbar']],
])
const layoutProperty = /^(?:all|box-sizing|display|position|top|right|bottom|left|inset(?:-.+)?|(?:min-|max-)?(?:height|width|block-size|inline-size)|(?:margin|padding|overflow|grid|flex|gap|align|justify|place)(?:-.+)?|(?:column|row)-gap|transform|translate|visibility|z-index|pointer-events)$/u
const desktopInset = /^--dsh-desktop-skin-(?:top|bottom)-inset$/u

function asciiLower(value) {
  return value.replace(/[A-Z]/gu, letter => letter.toLowerCase())
}

function targetsNativeAttribute({ name, namespace, operation }) {
  if (namespace && namespace.type !== 'any') return false
  const values = surfaceAttributes.get(asciiLower(name))
  if (values === undefined) return false
  if (!operation) return true
  const { operator, value, caseSensitivity } = operation
  if (value === '' && ['includes', 'prefix', 'suffix', 'substring'].includes(operator)) return false
  if (operator === 'includes' && /[\t\n\f\r ]/u.test(value)) return false
  if (values === null) return true
  // The registered data attribute values are lowercase ASCII.
  const needle = caseSensitivity === 'ascii-case-insensitive' ? asciiLower(value) : value
  return values.some(actual => {
    switch (operator) {
      case 'equal': return actual === needle
      case 'includes': return actual.split(/[\t\n\f\r ]+/u).includes(needle)
      case 'dash-match': return actual === needle || actual.startsWith(`${needle}-`)
      case 'prefix': return actual.startsWith(needle)
      case 'suffix': return actual.endsWith(needle)
      case 'substring': return actual.includes(needle)
      default: throw new Error(`Unknown CSS attribute operator: ${operator}`)
    }
  })
}

function targetsNativeSurface(selector, inherited = false) {
  const subject = selector.slice(selector.findLastIndex(component => component.type === 'combinator') + 1)
  if (subject.some(component => component.type === 'pseudo-element')) return false
  return subject.some(component => {
    if (component.type === 'nesting') return inherited
    if (component.type === 'id') return surfaceIds.has(component.name)
    if (component.type === 'attribute') return targetsNativeAttribute(component)
    return component.type === 'pseudo-class' && ['is', 'where'].includes(component.kind)
      && component.selectors.some(selector => targetsNativeSurface(selector, inherited))
  })
}

function propertyName(declaration) {
  if (declaration.property === 'custom') return declaration.value.name
  if (declaration.property === 'unparsed') return declaration.value.propertyId.property
  return declaration.property
}

export function collectProtectedSkinDeclarations(css, filename) {
  const findings = []
  const context = []
  transform({ filename, code: Buffer.isBuffer(css) ? css : Buffer.from(css), visitor: {
    Rule({ type, value }) {
      const { loc, rules, declarations, ...header } = value ?? {}
      const inherited = context.at(-1)?.protectedSubject ?? false
      const protectedSubject = type === 'style'
        ? header.selectors.some(selector => targetsNativeSurface(selector, inherited))
        : inherited
      context.push({ signature: [type, header], protectedSubject })
      if (type !== 'style' && type !== 'nested-declarations') return

      const ancestry = context.map(frame => frame.signature)
      for (const [important, list] of [[false, declarations?.declarations], [true, declarations?.importantDeclarations]]) {
        for (const declaration of list ?? []) {
          const property = propertyName(declaration)
          if (!important && !desktopInset.test(property) && !(protectedSubject && layoutProperty.test(property))) continue
          const fingerprint = createHash('sha256').update(JSON.stringify([ancestry, declaration, important],
            (key, value) => key === 'loc' && value?.source_index !== undefined ? undefined : value,
          )).digest('hex')
          findings.push({ line: loc.line + 1, property, important, fingerprint })
        }
      }
    },
    RuleExit() { context.pop() },
  } })
  return findings
}

export function unlistedSkinDeclarations(findings, historical = []) {
  const counts = new Map()
  for (const fingerprint of historical) counts.set(fingerprint, (counts.get(fingerprint) ?? 0) + 1)
  return findings.filter(({ fingerprint }) => {
    const remaining = counts.get(fingerprint) ?? 0
    if (!remaining) return true
    counts.set(fingerprint, remaining - 1)
    return false
  })
}

export function scanSkinLayoutCss(root = assetsRoot) {
  const cssFiles = readdirSync(root, { recursive: true }).filter(file => file.endsWith('.css')).sort()
  if (cssFiles.length === 0) throw new Error('No canonical V2 skin stylesheets were found')
  return new Map(cssFiles.map(file => {
    const filename = file.replaceAll('\\', '/')
    return [filename, collectProtectedSkinDeclarations(readFileSync(resolve(root, file)), filename)]
  }))
}

export function assertSkinLayoutCss() {
  const baseline = JSON.parse(readFileSync(baselineUrl, 'utf8'))
  if (baseline.schemaVersion !== 1) throw new Error('Invalid V2 skin CSS fingerprint baseline version')
  const stylesheets = scanSkinLayoutCss()
  const failures = []
  for (const [filename, findings] of stylesheets) {
    for (const { line, property, important, fingerprint } of unlistedSkinDeclarations(findings, baseline.files[filename])) {
      failures.push(`${filename}:${line} unexpected ${property}${important ? ' !important' : ''} (${fingerprint})`)
    }
  }
  if (failures.length) throw new Error(failures.join('\n'))
  return stylesheets.size
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(`V2 skin CSS historical layout and !important checks passed (${assertSkinLayoutCss()} files)`)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
