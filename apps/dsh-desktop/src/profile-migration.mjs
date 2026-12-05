import { desktopProfileDirectory } from './desktop-profile-identity.mjs'
import { readFileIfPresent, readJsonIfPresent } from './read-file-if-present.mjs'
import { writeFileAtomic } from './atomic-write-adapter.mjs'
import { withDesktopProfilePatchWriter } from './profile-patch-commit.mjs'
import { randomUUID } from 'node:crypto'
import { readFile, realpath, rm } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import semver from 'semver'
import YAML from 'yaml'

import { validatePluginSpec } from './extensions/plugins.mjs'
import { managedPatchBounds } from './managed-profile-patch.mjs'

const PLAN_TTL_MS = 15 * 60 * 1_000
const MIGRATION_PATCH_START = '# --- dsh-web-profile-migration managed (reviewed by Desktop) ---'
const MIGRATION_PATCH_END = '# --- end dsh-web-profile-migration managed ---'
const SENSITIVE_KEY = /(?:api[-_]?key|credential|password|private[-_]?key|secret|token|cookie)/iu

async function readJson(path) {
  try {
    return await readJsonIfPresent(path)
  } catch (error) {
    throw new Error(`web profile manifest is invalid: ${path}`, { cause: error })
  }
}

function parsePatch(raw, label) {
  if (raw === undefined || raw.length === 0) return []
  let value
  try {
    value = YAML.parse(raw.toString('utf8'))
  } catch (error) {
    throw new Error(`${label} is invalid YAML`, { cause: error })
  }
  if (value === null) return []
  if (!Array.isArray(value)) throw new Error(`${label} must contain a patch array`)
  return value
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function containsSensitiveKey(value, depth = 0) {
  if (depth > 24) return true
  if (Array.isArray(value)) return value.some((item) => containsSensitiveKey(item, depth + 1))
  if (!isRecord(value)) return false
  return Object.entries(value).some(([key, item]) => SENSITIVE_KEY.test(key) || containsSensitiveKey(item, depth + 1))
}

function collectPatchIds(value, ids = new Set(), depth = 0) {
  if (depth > 24) return ids
  if (Array.isArray(value)) {
    for (const item of value) collectPatchIds(item, ids, depth + 1)
  } else if (isRecord(value)) {
    if (typeof value.id === 'string' && /^[a-z0-9][a-z0-9._:-]{0,127}$/iu.test(value.id)) ids.add(value.id)
    for (const item of Object.values(value)) collectPatchIds(item, ids, depth + 1)
  }
  return ids
}

async function readBundlePatch(profileDir, name, manifest) {
  const relativePatch = manifest?.dsh?.bundle?.patch
  const normalizedPatch = typeof relativePatch === 'string' && relativePatch.startsWith('./')
    ? relativePatch.slice(2)
    : relativePatch
  if (
    typeof normalizedPatch !== 'string'
    || normalizedPatch.length === 0
    || normalizedPatch.includes('\\')
    || isAbsolute(normalizedPatch)
    || normalizedPatch.split('/').some((part) => part === '..' || part === '.' || part === '')
  ) return []
  const packageRoot = join(profileDir, 'node_modules', ...name.split('/'))
  try {
    const [realRoot, realPatch] = await Promise.all([
      realpath(packageRoot),
      realpath(resolve(packageRoot, ...normalizedPatch.split('/'))),
    ])
    const escaped = relative(realRoot, realPatch)
    if (escaped === '..' || escaped.startsWith(`..${sep}`) || isAbsolute(escaped)) return []
    return parsePatch(await readFile(realPatch), `${name} bundle patch`)
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
}

function ownersOf(row, idsByPackage, packageNames) {
  const owners = new Set()
  if (!isRecord(row)) return owners
  if (typeof row.name === 'string' && packageNames.has(row.name)) owners.add(row.name)
  if (typeof row.id === 'string') {
    for (const [name, ids] of idsByPackage) if (ids.has(row.id)) owners.add(name)
  }
  return owners
}

function planConfiguration(rows, idsByPackage, packageNames) {
  const items = []
  let skipped = 0
  const add = (value, owners) => {
    if (owners.size === 0) return
    if (containsSensitiveKey(value)) {
      skipped += 1
      return
    }
    items.push(Object.freeze({ packages: Object.freeze([...owners].toSorted()), value: structuredClone(value) }))
  }
  for (const row of rows) {
    const directOwners = ownersOf(row, idsByPackage, packageNames)
    if (directOwners.size > 0) {
      add(row, directOwners)
      continue
    }
    if (!isRecord(row) || !Array.isArray(row.insert)) continue
    for (const child of row.insert) {
      const owners = ownersOf(child, idsByPackage, packageNames)
      if (owners.size > 0) add({ ...row, insert: [child] }, owners)
    }
  }
  return Object.freeze({ items: Object.freeze(items), skipped })
}

function configTarget(row) {
  if (!isRecord(row)) return undefined
  if (Array.isArray(row.insert)) {
    if (row.insert.length !== 1) return undefined
    const child = configTarget(row.insert[0])
    return child && { ...row, insert: [child] }
  }
  if (typeof row.id !== 'string' && typeof row.name !== 'string') return undefined
  const { config, ...operation } = row
  return operation
}

function mergeManagedSection(raw, fragments, selected) {
  if (!fragments.length) return raw
  const text = raw?.toString('utf8') ?? ''
  let bounds
  try {
    bounds = managedPatchBounds(text, MIGRATION_PATCH_START, MIGRATION_PATCH_END)
  } catch (cause) {
    throw new Error('web profile migration section boundaries are ambiguous', { cause })
  }
  if (bounds === undefined) {
    let prefix = text
    const document = YAML.parseDocument(text, { intAsBigInt: true })
    if (YAML.isSeq(document.contents) && document.contents.flow) {
      if (document.contents.items.length) {
        document.contents.flow = false
        prefix = String(document)
      } else {
        const [start, end] = document.contents.range
        prefix = text.slice(0, start) + text.slice(end)
      }
    }
    const separator = !prefix || prefix.endsWith('\n') ? '' : '\n'
    const result = prefix + separator + MIGRATION_PATCH_START + '\n'
      + YAML.stringify(fragments.map(item => item.value)) + MIGRATION_PATCH_END + '\n'
    parsePatch(result, 'desktop profile cordis.patch.yml')
    return Buffer.from(result)
  }
  const start = text.indexOf('\n', bounds.bodyStart) + 1
  const end = bounds.bodyEnd
  const body = text.slice(start, end)
  const document = YAML.parseDocument(body, { keepSourceTokens: true, intAsBigInt: true })
  if (document.errors.length || (document.contents !== null && !YAML.isSeq(document.contents))) {
    throw new Error('web profile migration section must contain a valid patch array')
  }
  const previous = parsePatch(body, 'web profile migration section')
  const targets = fragments.filter(item => item.packages.every(name => selected.has(name)))
    .map(item => configTarget(item.value)).filter(Boolean)
  const pending = fragments.map(item => item.value)
  const slots = []
  for (const [index, row] of previous.entries()) {
    // Legacy sections have no ownership metadata. Reuse slots only for
    // reviewed operations owned by this selection. Preserve all other rows.
    const rowTarget = configTarget(row)
    if (rowTarget && targets.some(target => isDeepStrictEqual(target, rowTarget))) slots.push(index)
    else {
      const same = pending.findIndex(value => isDeepStrictEqual(value, row))
      if (same !== -1) pending.splice(same, 1)
    }
  }
  let merged = body
  const sequence = document.contents
  if (sequence?.flow || sequence?.srcToken.indent > 0) {
    // Edited legacy sections can use an inline or indented sequence. Keep comments and
    // scalar nodes on rows outside the selection when returning to block YAML.
    sequence.flow = false
    for (let position = slots.length - 1; position >= 0; position--) {
      const index = slots[position]
      sequence.items.splice(index, 1, ...(position < pending.length ? [document.createNode(pending[position])] : []))
    }
    sequence.items.push(...pending.slice(slots.length).map(value => document.createNode(value)))
    merged = String(document)
  } else {
    // Splice only claimed sequence items. Unselected YAML (including comments,
    // tags and scalar spelling) stays byte-for-byte in its original position.
    for (let position = slots.length - 1; position >= 0; position--) {
      const index = slots[position]
      if (position < pending.length && isDeepStrictEqual(previous[index], pending[position])) continue
      const token = sequence.srcToken.items[index].start.find(item => item.type === 'seq-item-ind')
      const replacement = position < pending.length ? YAML.stringify([pending[position]]) : ''
      merged = merged.slice(0, token.offset) + replacement + merged.slice(sequence.items[index].range[2])
    }
    if (pending.length > slots.length) merged += YAML.stringify(pending.slice(slots.length))
  }
  if (merged === body) return raw
  const result = text.slice(0, start) + merged + text.slice(end)
  parsePatch(result, 'desktop profile cordis.patch.yml')
  return Buffer.from(result)
}

function replaceExpectedPatch(dshHome, profileDir, expected, content) {
  return withDesktopProfilePatchWriter(dshHome, profileDir, async path => {
    if (!isDeepStrictEqual(await readFileIfPresent(path), expected)) {
      throw new Error('desktop profile cordis.patch.yml changed during web profile migration')
    }
    if (content === expected) return
    if (content === undefined) await rm(path, { force: true })
    else await writeFileAtomic(path, content, { mode: 0o600 })
  })
}

export class WebProfileMigrationService {
  constructor({ dshHome, pluginManager, now = () => Date.now() }) {
    if (typeof dshHome !== 'string' || typeof pluginManager?.inspect !== 'function') {
      throw new TypeError('web profile migration requires dshHome and plugin manager inspection')
    }
    this.dshHome = dshHome
    this.webProfileDir = join(dshHome, 'profiles', 'web')
    this.desktopProfileDir = desktopProfileDirectory(dshHome)
    this.pluginManager = pluginManager
    this.now = now
    this.plans = new Map()
  }

  async preview() {
    const manifest = await readJson(join(this.webProfileDir, 'package.json'))
    if (manifest === undefined) return Object.freeze({ available: false, items: Object.freeze([]) })
    const desktop = new Map((await this.pluginManager.inventory()).map((item) => [item.name, item]))
    const dependencies = manifest.dependencies
    if (dependencies === null || typeof dependencies !== 'object' || Array.isArray(dependencies)) {
      throw new Error('web profile dependencies are invalid')
    }
    const items = []
    const idsByPackage = new Map()
    for (const [name, version] of Object.entries(dependencies).toSorted(([left], [right]) => left.localeCompare(right))) {
      try {
        if (validatePluginSpec(name).name !== name) throw new TypeError('package name includes a version')
      } catch {
        items.push(Object.freeze({ name, requested: version, status: 'incompatible', reason: 'invalid-package-name' }))
        continue
      }
      if (typeof version !== 'string' || semver.valid(version) === null) {
        items.push(Object.freeze({ name, requested: version, status: 'incompatible', reason: 'version-is-not-exact' }))
        continue
      }
      const sourceManifest = await readJson(join(this.webProfileDir, 'node_modules', ...name.split('/'), 'package.json'))
      if (sourceManifest !== undefined) {
        idsByPackage.set(name, collectPatchIds(await readBundlePatch(this.webProfileDir, name, sourceManifest)))
      }
      let inspected
      try {
        inspected = await this.pluginManager.inspect(`${name}@${version}`)
      } catch (error) {
        items.push(Object.freeze({
          name,
          requested: version,
          status: 'missing',
          sourceMissing: sourceManifest === undefined,
          reason: String(error?.message ?? error).slice(0, 500),
        }))
        continue
      }
      if (inspected.status === 'managed') {
        items.push(Object.freeze({ name, requested: version, status: 'managed', reason: 'desktop-managed' }))
        continue
      }
      if (!inspected.bundle || inspected.compatibility.status === 'incompatible') {
        items.push(Object.freeze({
          name,
          requested: version,
          status: 'incompatible',
          sourceMissing: sourceManifest === undefined,
          reasons: inspected.compatibility.reasons,
        }))
        continue
      }
      const current = desktop.get(name)
      const status = current?.version === inspected.version
        ? 'already-installed'
        : inspected.compatibility.status === 'unknown'
          ? 'unknown'
          : current === undefined ? 'install' : 'update'
      items.push(Object.freeze({
        name,
        requested: version,
        version: inspected.version,
        spec: inspected.spec,
        status,
        sourceMissing: sourceManifest === undefined,
        ...(current?.version ? { currentVersion: current.version } : {}),
      }))
    }
    const sourcePatch = parsePatch(await readFileIfPresent(join(this.webProfileDir, 'cordis.patch.yml')), 'web profile cordis.patch.yml')
    const packageNames = new Set(Object.keys(dependencies))
    const configuration = planConfiguration(sourcePatch, idsByPackage, packageNames)
    const id = randomUUID()
    const record = Object.freeze({ id, createdAt: this.now(), items: Object.freeze(items), configuration })
    this.plans.set(id, record)
    return Object.freeze({
      available: true,
      id,
      items: record.items.map((item) => ({ ...item })),
      configuration: Object.freeze({ fragments: configuration.items.length, skipped: configuration.skipped }),
    })
  }

  selectedSpecs(id, selectedNames, { allowUnknown = false } = {}) {
    const { specs } = this.resolveSelection(id, selectedNames, { allowUnknown })
    return specs
  }

  resolveSelection(id, selectedNames, { allowUnknown = false } = {}) {
    const record = this.plans.get(id)
    if (record === undefined || this.now() - record.createdAt > PLAN_TTL_MS) {
      this.plans.delete(id)
      throw new Error('web profile migration preview expired')
    }
    if (!Array.isArray(selectedNames) || selectedNames.some((name) => typeof name !== 'string')) {
      throw new TypeError('web profile migration selection is invalid')
    }
    const selected = new Set(selectedNames)
    if (selected.size !== selectedNames.length) throw new TypeError('web profile migration selection contains duplicates')
    const eligible = new Map(record.items
      .filter((item) => ['install', 'update', 'unknown'].includes(item.status))
      .map((item) => [item.name, item]))
    const specs = []
    for (const name of selected) {
      const item = eligible.get(name)
      if (item === undefined) throw new TypeError(`web profile item cannot be migrated: ${name}`)
      if (item.status === 'unknown' && !allowUnknown) throw new Error(`${name} has unknown Desktop compatibility`)
      specs.push(item.spec)
    }
    return Object.freeze({ record, names: Object.freeze([...selected]), specs: Object.freeze(specs) })
  }

  async stageConfig(record, selectedNames) {
    if (!record || !Array.isArray(selectedNames)) throw new TypeError('web profile configuration selection is invalid')
    const selected = new Set(selectedNames)
    const fragments = record.configuration.items
      .filter((item) => item.packages.some((name) => selected.has(name)))
    const { dshHome, desktopProfileDir } = this
    const target = join(desktopProfileDir, 'cordis.patch.yml')
    const before = await readFileIfPresent(target)
    const next = mergeManagedSection(before, fragments, selected)
    let active = true
    let applied = false
    return Object.freeze({
      fragments: fragments.length,
      apply: async () => {
        if (!active || applied) throw new Error('web profile configuration transaction is not applicable')
        if (fragments.length > 0) await replaceExpectedPatch(dshHome, desktopProfileDir, before, next)
        applied = true
        return true
      },
      rollback: async () => {
        if (!active) return false
        if (applied && next !== before) await replaceExpectedPatch(dshHome, desktopProfileDir, next, before)
        active = false
        return true
      },
      commit: () => {
        if (!active) return false
        active = false
        return true
      },
    })
  }

  forget(id) {
    return this.plans.delete(id)
  }
}
