import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
let members

/** Pet plugins are composed into the Desktop bundle with explicit row IDs (`pet`, `dafeiyu-pet`)
 * so their switches in the official Plugins panel must control those exact composed rows. */
const EXTRA_DESKTOP_FEATURE_ROWS = {
  '@linxin666/dsh-pet': ['pet'],
  'dsh-dafeiyu-pet': ['dafeiyu-pet'],
}

/** Only these exact Desktop composition rows belong to the switch on a native feature card. */
export function workbenchFeatureRows() {
  const catalog = require('@ningbainb/ningbainbdsh/catalog.json')
  const fromCatalog = Object.fromEntries(catalog.members
    .filter(member => member.role === 'feature' && member.name.startsWith('@ningbainb/') && member.desktopIds.length)
    .map(member => [member.name, member.desktopIds]))
  return { ...fromCatalog, ...EXTRA_DESKTOP_FEATURE_ROWS }
}

// Read the same shipped catalog as the Dock, only when the native inventory is requested.
function catalogMembers() {
  if (!members) {
    const catalog = require('@ningbainb/ningbainbdsh/catalog.json')
    const brand = catalog.name.split('/').at(-1)
    members = new Map(catalog.members.map(({ name, displayName, description }) => [name, {
      title: displayName,
      description: { en: brand + ' · ' + description.en, zh: brand + ' · ' + description.zh },
    }]))
    members.set(catalog.name, {
      title: { en: brand, zh: brand },
      description: { en: 'Community workbench suite by ' + catalog.integrationAuthor, zh: catalog.integrationAuthor + ' 的社区工作台套件' },
    })
  }
  return members
}

function translated(existing, display) {
  return { ...(typeof existing === 'object' ? existing : {}), ...display }
}

function bundleMeta(meta, copy) {
  return { ...meta, title: translated(meta?.title, copy.title), description: translated(meta?.description, copy.description) }
}

function presentRow(row, catalog) {
  const name = row?.moduleName
  if (typeof name !== 'string') return row
  const root = name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/')
  const copy = catalog.get(root)
  if (!copy) return row
  if (name === root) return { ...row, meta: bundleMeta(row.meta, copy) }
  // A named submodule can have its own role and description. Fill only the raw specifier fallback.
  const current = row.meta?.title
  if (typeof current === 'string' && current !== name) return row
  const suffix = name.slice(root.length + 1)
  const title = typeof current === 'object' ? { ...current } : {}
  for (const lang of ['en', 'zh']) {
    if (!title[lang] || title[lang] === name) title[lang] = copy.title[lang] + ' · ' + suffix
  }
  return { ...row, meta: { ...row.meta, title } }
}

/** Change native display metadata while preserving package identities, controls and diagnostics. */
export function presentWorkbenchBundles(bundles) {
  if (!Array.isArray(bundles)) return bundles
  const catalog = catalogMembers()
  return bundles.map(bundle => {
    const copy = catalog.get(bundle?.name)
    if (!copy || !Array.isArray(bundle.rows)) return bundle
    return { ...bundle, meta: bundleMeta(bundle.meta, copy), rows: bundle.rows.map(row => presentRow(row, catalog)) }
  })
}
