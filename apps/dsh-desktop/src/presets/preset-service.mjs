import { writeFileAtomic } from '../atomic-write-adapter.mjs'
import { readFileIfPresent } from '../read-file-if-present.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, link, lstat, mkdir, mkdtemp, opendir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'

import YAML from 'yaml'

import { PRESET_LIMITS, createPresetBuffer, readPresetBuffer, readPresetFileBytes, selectPortableSettings } from './preset-archive.mjs'
import { BUNDLED_WORK_PACKS, createBundledWorkPack, WORK_PACK_CAPABILITIES } from './bundled-work-packs.mjs'

const PLAN_TTL_MS = 15 * 60 * 1_000
const MAX_OPEN_PLANS = 8
const CONFLICT_CHOICES = new Set(['cancel', 'preset', 'skip'])

function hash(value) {
  return createHash('sha256').update(value).digest('hex')
}

async function readOptionalJson(path, fallback) {
  const value = await readFileIfPresent(path)
  if (value === undefined) return fallback
  try {
    return JSON.parse(value.toString('utf8'))
  } catch (error) {
    throw new Error(`preset state file is invalid: ${path}`, { cause: error })
  }
}

async function readOptionalYaml(path, fallback) {
  const value = await readFileIfPresent(path)
  if (value === undefined) return fallback
  try {
    return YAML.parse(value.toString('utf8')) ?? fallback
  } catch (error) {
    throw new Error(`preset settings YAML is invalid: ${path}`, { cause: error })
  }
}

async function exists(path) {
  try {
    return await lstat(path)
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
}

function sameDirectory(before, current) {
  if (!before || !current) return before === current
  return current.isDirectory() && before.dev === current.dev && before.ino === current.ino && before.birthtimeMs === current.birthtimeMs
}

// Capture only conflicting skills named by the archive. An unreadable or
// oversized local skill can still be skipped without blocking the other items.
async function skillFingerprint(root, budget = { entries: 0, bytes: 0 }) {
  const entries = []
  const pending = ['']
  try {
    while (pending.length) {
      const prefix = pending.pop()
      for await (const entry of await opendir(join(root, prefix))) {
        if (++budget.entries > PRESET_LIMITS.entries) return undefined
        const name = prefix ? `${prefix}/${entry.name}` : entry.name
        const path = join(root, name)
        const info = await lstat(path)
        if (info.isDirectory()) {
          entries.push(JSON.stringify([name, 'directory']))
          pending.push(name)
          continue
        }
        if (!info.isFile() || (budget.bytes += info.size) > PRESET_LIMITS.totalBytes) return undefined
        const digest = createHash('sha256')
        let bytes = 0
        for await (const chunk of createReadStream(path, {
          flags: constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0), end: info.size,
        })) {
          bytes += chunk.length
          digest.update(chunk)
        }
        if (bytes !== info.size) return undefined
        entries.push(JSON.stringify([name, digest.digest('hex')]))
      }
    }
    return hash(entries.sort().join('\n'))
  } catch {
    return undefined
  }
}

async function matchesImportedSkill(root, files) {
  const directories = new Set()
  for (const name of files.keys()) {
    for (let i = name.indexOf('/'); i >= 0; i = name.indexOf('/', i + 1)) directories.add(name.slice(0, i))
  }
  let seen = 0
  const pending = ['']
  while (pending.length) {
    const prefix = pending.pop()
    for await (const entry of await opendir(join(root, prefix))) {
      const name = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory() && directories.has(name)) { pending.push(name); continue }
      const expected = files.get(name)
      if (!expected || !entry.isFile()) return false
      const path = join(root, name)
      if ((await lstat(path)).size !== expected.length || !(await readFile(path)).equals(expected)) return false
      seen++
    }
  }
  return seen === files.size
}

function replaceFile(path, content) {
  return writeFileAtomic(path, content, { mode: 0o600 })
}

async function installExclusive(source, path) {
  try { await link(source, path) } catch (error) {
    // Removable volumes can support exclusive file creation without hard links.
    if (!['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EINVAL'].includes(error?.code)) throw error
    await copyFile(source, path, constants.COPYFILE_EXCL)
  }
}

async function swapConfig(path, expected, replacement, stageRoot, recoveryErrors) {
  const changed = () => new Error(`Configuration changed. Review the preset again: ${basename(path)}`)
  const current = await readFileIfPresent(path)
  if (expected === undefined ? current !== undefined : !current?.equals(expected)) throw changed()

  // Claim the current file before checking its bytes again. Publish only into an
  // empty name so an editor creating the file during the swap always wins.
  const displaced = expected === undefined ? undefined : join(stageRoot, `displaced-${basename(path)}-${randomUUID()}`)
  if (displaced) await rename(path, displaced)
  try {
    if (displaced && !(await readFile(displaced)).equals(expected)) throw changed()
    if (replacement) await installExclusive(replacement, path)
  } catch (error) {
    if (displaced) {
      try { await installExclusive(displaced, path) } catch (restoreError) { recoveryErrors.push(restoreError) }
    }
    if (error?.code === 'EEXIST') throw changed()
    throw error
  }
}

async function collectSkillFiles(root) {
  const skills = new Map()
  let count = 0
  let bytes = 0
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return skills
    throw error
  }
  for (const entry of entries.toSorted((left, right) => left.name.localeCompare(right.name))) {
    if (!entry.isDirectory() || entry.name === '.system') continue
    const skillRoot = join(root, entry.name)
    const files = new Map()
    const visit = async (directory) => {
      for (const child of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, child.name)
        const metadata = await lstat(path)
        if (metadata.isSymbolicLink()) throw new Error(`preset export refuses symbolic link ${path}`)
        if (metadata.isDirectory()) {
          await visit(path)
          continue
        }
        if (!metadata.isFile()) throw new Error(`preset export refuses special file ${path}`)
        count += 1
        bytes += metadata.size
        if (count > 512 || bytes > 32 * 1024 * 1024) throw new Error('preset skills exceed the export limit')
        files.set(relative(skillRoot, path).split(sep).join('/'), await readFile(path))
      }
    }
    await visit(skillRoot)
    if (files.size > 0) skills.set(entry.name, files)
  }
  return skills
}

function capabilityPlan(required, runtimeProbe) {
  const available = new Set((runtimeProbe?.capabilities ?? [])
    .filter((item) => item.status === 'available')
    .map((item) => item.id))
  return required.map((id) => Object.freeze({ id, available: available.has(id) }))
}

function validateChoice(value, label, fallback = null) {
  const choice = value ?? fallback
  if (!CONFLICT_CHOICES.has(choice)) throw new TypeError(`invalid preset conflict choice for ${label}`)
  if (choice === 'cancel') throw new Error(`preset import canceled at ${label}`)
  return choice
}

function publicPlan(record) {
  const { parsed, id, sha256, packages, skills, capabilities } = record
  return Object.freeze({
    id,
    sha256,
    manifest: structuredClone(parsed.manifest),
    trust: structuredClone(parsed.trust),
    requiredSecrets: [...parsed.manifest.requiredSecrets],
    capabilities: capabilities.map((item) => ({ ...item })),
    packages: packages.map((item) => ({ ...item })),
    settings: Object.keys(parsed.settings).toSorted(),
    taskTemplates: parsed.taskTemplates.length,
    skills: skills.map((item) => ({ ...item })),
    ...(record.workPack === undefined ? {} : { workPack: record.workPack }),
  })
}

export class PresetService {
  constructor({
    dshHome,
    desktopVersion,
    runtimeVersion,
    pluginManager,
    runtimeProvider,
    now = () => Date.now(),
  }) {
    if (typeof dshHome !== 'string' || dshHome.length === 0) throw new TypeError('preset service requires dshHome')
    if (typeof pluginManager?.inventory !== 'function' || typeof pluginManager?.portablePackages !== 'function') {
      throw new TypeError('preset service requires a plugin manager')
    }
    if (typeof runtimeProvider?.probe !== 'function') throw new TypeError('preset service requires a runtime provider')
    this.dshHome = dshHome
    this.desktopVersion = desktopVersion
    this.runtimeVersion = runtimeVersion
    this.pluginManager = pluginManager
    this.runtimeProvider = runtimeProvider
    this.now = now
    this.plans = new Map()
    this.settingsPath = join(dshHome, 'settings.yaml')
    this.taskTemplatesPath = join(dshHome, 'task-templates.json')
    this.skillsRoot = join(dshHome, 'skills')
  }

  async exportFile(path, { name = 'DeepSeek Harness Desktop preset', description = '' } = {}) {
    const [packages, rawSettings, taskTemplates, skills] = await Promise.all([
      this.pluginManager.portablePackages(),
      readOptionalYaml(this.settingsPath, {}),
      readOptionalJson(this.taskTemplatesPath, []),
      collectSkillFiles(this.skillsRoot),
    ])
    const { settings, skipped } = selectPortableSettings(rawSettings)
    const buffer = createPresetBuffer({
      manifest: {
        name,
        description,
        createdAt: new Date(this.now()).toISOString(),
        source: { desktopVersion: this.desktopVersion, runtimeVersion: this.runtimeVersion },
        requiredCapabilities: ['runtime.lifecycle', 'profile.paths'],
        requiredSecrets: [],
      },
      packages,
      settings,
      skills,
      taskTemplates,
      readme: '# DeepSeek Harness Desktop preset\n\nIntegrity verified does not establish publisher identity. Review the import plan before applying it.\n',
    })
    await replaceFile(path, buffer)
    return Object.freeze({
      bytes: buffer.length,
      sha256: hash(buffer),
      packages: packages.length,
      skills: skills.size,
      skipped,
    })
  }

  async previewFile(path) {
    return this.previewBuffer(await readPresetFileBytes(path))
  }

  listBundledWorkPacks() {
    const capabilities = Object.freeze(capabilityPlan(WORK_PACK_CAPABILITIES, this.runtimeProvider.probe()))
    return BUNDLED_WORK_PACKS.map(pack => Object.freeze({ ...pack, capabilities }))
  }

  async previewBundledWorkPack(id) {
    const { pack, buffer } = createBundledWorkPack(id, {
      desktopVersion: this.desktopVersion,
      runtimeVersion: this.runtimeVersion,
      createdAt: new Date(this.now()).toISOString(),
    })
    return this.#preview(buffer, pack)
  }

  async previewBuffer(buffer) {
    return this.#preview(buffer)
  }

  async #preview(buffer, workPack) {
    const parsed = readPresetBuffer(buffer)
    const inventory = workPack ? [] : await this.pluginManager.inventory()
    const installed = new Map(inventory.map((item) => [item.name, item]))
    const inspections = typeof this.pluginManager.inspect === 'function'
      ? await Promise.all(parsed.packages.map(async (item) => {
          try {
            return await this.pluginManager.inspect(`${item.name}@${item.version}`)
          } catch (error) {
            return Object.freeze({
              status: 'unavailable',
              error: String(error?.message ?? error).slice(0, 300),
            })
          }
        }))
      : parsed.packages.map(() => undefined)
    const packages = parsed.packages.map((item, index) => {
      const current = installed.get(item.name)
      const inspection = inspections[index]
      const status = current === undefined
        ? 'install'
        : current.version === item.version
          ? 'skip'
          : 'conflict'
      return Object.freeze({
        ...item,
        status,
        ...(current?.version ? { currentVersion: current.version } : {}),
        review: inspection === undefined
          ? Object.freeze({ status: 'verify-on-prepare' })
          : Object.freeze({
              status: inspection.compatibility?.status ?? inspection.status,
              reasons: [...(inspection.compatibility?.reasons ?? [])],
              bundle: inspection.bundle === true,
              integrityVerified: inspection.integrity === item.integrity,
              ...(inspection.error ? { error: inspection.error } : {}),
            }),
      })
    })
    const skills = []
    const skillBaselines = new Map()
    const budget = { entries: 0, bytes: 0 }
    for (const name of parsed.skills.keys()) {
      const target = join(this.skillsRoot, name)
      const before = await exists(target)
      let status = before ? 'conflict' : 'install'
      if (before?.isDirectory()) {
        if (workPack && await matchesImportedSkill(target, parsed.skills.get(name)).catch(() => false)) {
          status = 'installed'
        } else {
          skillBaselines.set(name, { before, fingerprint: await skillFingerprint(target, budget) })
        }
      }
      skills.push(Object.freeze({ name, status }))
    }
    const capabilities = capabilityPlan(parsed.manifest.requiredCapabilities, this.runtimeProvider.probe())
    const id = randomUUID()
    const record = Object.freeze({
      id,
      sha256: hash(buffer),
      parsed,
      workPack,
      packages: Object.freeze(packages),
      skills: Object.freeze(skills),
      skillBaselines,
      capabilities: Object.freeze(capabilities),
      createdAt: this.now(),
    })
    for (const [planId, candidate] of this.plans) {
      if (this.now() - candidate.createdAt > PLAN_TTL_MS) this.plans.delete(planId)
    }
    while (this.plans.size >= MAX_OPEN_PLANS) this.plans.delete(this.plans.keys().next().value)
    this.plans.set(id, record)
    return publicPlan(record)
  }

  resolvePlan(id) {
    if (typeof id !== 'string') throw new TypeError('preset plan identifier is invalid')
    const record = this.plans.get(id)
    if (record === undefined || this.now() - record.createdAt > PLAN_TTL_MS) {
      this.plans.delete(id)
      throw new Error('preset preview expired; select the file again')
    }
    const capabilities = record.workPack
      ? capabilityPlan(record.parsed.manifest.requiredCapabilities, this.runtimeProvider.probe())
      : record.capabilities
    if (capabilities.some((item) => !item.available)) {
      throw new Error('preset requires runtime capabilities that are unavailable')
    }
    return record
  }

  verifyPackageCandidates(record, items) {
    if (!Array.isArray(items)) {
      throw new TypeError('prepared preset packages are invalid')
    }
    const expected = new Map(record.parsed.packages.map((item) => [item.name, item]))
    const seen = new Set()
    for (const item of items) {
      const lock = expected.get(item.name)
      if (
        lock === undefined
        || seen.has(item.name)
        || item.version !== lock.version
        || item.integrity !== lock.integrity
        || item.bundle !== true
        || item.status !== 'compatible'
      ) {
        throw new Error(`prepared package does not match the reviewed Preset lock: ${String(item?.name ?? 'unknown')}`)
      }
      seen.add(item.name)
    }
    return true
  }

  packageSpecs(record, decisions = {}) {
    return record.packages.flatMap((item) => {
      if (item.status === 'skip') return []
      const reviewedUnsafe = item.review.status !== 'verify-on-prepare' && (
        item.review.status !== 'compatible'
        || item.review.bundle !== true
        || item.review.integrityVerified !== true
      )
      const choice = validateChoice(
        decisions[item.name],
        item.name,
        item.status === 'conflict' || reviewedUnsafe ? undefined : 'preset',
      )
      if (choice === 'skip') return []
      if (reviewedUnsafe) throw new Error(`preset package review failed for ${item.name}`)
      return [`${item.name}@${item.version}`]
    })
  }

  async stageConfig(record, decisions = {}) {
    const parsed = record.parsed
    const settingsChoice = record.workPack ? 'skip' : validateChoice(decisions.settings, 'settings', 'preset')
    const templatesChoice = record.workPack ? 'skip' : validateChoice(decisions.taskTemplates, 'task templates', 'preset')
    await mkdir(this.dshHome, { recursive: true })
    await mkdir(this.skillsRoot, { recursive: true })
    const settingsBefore = settingsChoice === 'preset' ? await readFileIfPresent(this.settingsPath) : undefined
    const templatesBefore = templatesChoice === 'preset' ? await readFileIfPresent(this.taskTemplatesPath) : undefined
    let settingsAfter
    if (settingsChoice === 'preset') {
      let current = {}
      if (settingsBefore !== undefined) {
        try {
          current = YAML.parse(settingsBefore.toString('utf8')) ?? {}
        } catch (error) {
          throw new Error(`preset settings YAML is invalid: ${this.settingsPath}`, { cause: error })
        }
      }
      if (current === null || typeof current !== 'object' || Array.isArray(current)) {
        throw new Error('current settings.yaml root must be an object')
      }
      settingsAfter = Buffer.from(YAML.stringify({ ...current, ...parsed.settings }))
    }
    const stageRoot = await mkdtemp(join(this.dshHome, '.dshpreset-stage-'))
    const stagedSkillsRoot = join(stageRoot, 'skills')
    const backupSkillsRoot = join(stageRoot, 'backup-skills')
    await mkdir(stagedSkillsRoot, { recursive: true })
    await mkdir(backupSkillsRoot, { recursive: true })
    const selectedSkills = []
    const configs = [
      [this.settingsPath, settingsBefore, settingsAfter],
      [this.taskTemplatesPath, templatesBefore, templatesChoice === 'preset' ? Buffer.from(`${JSON.stringify(parsed.taskTemplates, null, 2)}\n`) : undefined],
    ].filter(([, before, after]) => after !== undefined && !before?.equals(after))
      .map(([path, before, after]) => ({ path, before, after, staged: join(stageRoot, 'next-' + basename(path)),
        backup: before === undefined ? undefined : join(stageRoot, 'backup-config', basename(path)) }))
    try {
      for (const { before, after, staged, backup } of configs) {
        await writeFile(staged, after, { flag: 'wx', mode: 0o600 })
        if (backup) {
          await mkdir(dirname(backup), { recursive: true, mode: 0o700 })
          await writeFile(backup, before, { flag: 'wx', mode: 0o600 })
        }
      }
      for (const item of record.skills) {
        if (item.status === 'installed') continue
        const choice = validateChoice(
          decisions.skills?.[item.name],
          `skill ${item.name}`,
          item.status === 'conflict' ? undefined : 'preset',
        )
        if (choice === 'skip') continue
        const target = join(this.skillsRoot, item.name)
        const targetMetadata = await exists(target)
        if (Boolean(targetMetadata) !== (item.status === 'conflict')) {
          throw new Error(`Skill changed after preview. Preview the preset again: ${item.name}`)
        }
        if (targetMetadata?.isSymbolicLink()) throw new Error(`skill conflict target is a symbolic link: ${item.name}`)
        if (targetMetadata && !targetMetadata.isDirectory()) throw new Error(`skill conflict target is not a directory: ${item.name}`)
        const baseline = record.skillBaselines.get(item.name)
        if (targetMetadata && (!baseline?.fingerprint || !sameDirectory(baseline.before, targetMetadata))) {
          throw new Error(`Cannot verify the local skill. Skip it or preview again: ${item.name}`)
        }
        const staged = join(stagedSkillsRoot, item.name)
        for (const [relativePath, content] of parsed.skills.get(item.name)) {
          const path = join(staged, ...relativePath.split('/'))
          await mkdir(dirname(path), { recursive: true })
          await writeFile(path, content, { flag: 'wx' })
        }
        selectedSkills.push({ name: item.name, before: targetMetadata, fingerprint: baseline?.fingerprint })
      }
    } catch (error) {
      await rm(stageRoot, { recursive: true, force: true })
      throw error
    }

    let active = true
    let applied = false
    const changedConfigs = []
    const recoveryErrors = []
    const changedSkills = []
    const rollback = async () => {
      if (!active) return false
      const errors = recoveryErrors
      if (applied) {
        for (const { name, target, backup, installed } of changedSkills.toReversed()) {
          try {
            if (!sameDirectory(installed, await exists(target))) throw new Error(`Cannot roll back a changed skill directory: ${target}`)
            if (installed) {
              const staged = join(stagedSkillsRoot, name)
              await rename(target, staged)
              let unchanged = false
              try {
                unchanged = await matchesImportedSkill(staged, parsed.skills.get(name))
              } finally {
                if (!unchanged && !await exists(target)) await rename(staged, target)
              }
              if (!unchanged) throw new Error(`Local edits prevented rollback of skill: ${name}`)
            }
            if (backup) await rename(backup, target)
          } catch (error) {
            errors.push(error)
          }
        }
        for (const { path, after, backup } of changedConfigs.toReversed()) {
          try { await swapConfig(path, after, backup, stageRoot, errors) } catch (error) { errors.push(error) }
        }
      }
      active = false
      if (errors.length > 0) throw new AggregateError(errors, `Preset rollback incomplete. Recovery files retained at ${stageRoot}`)
      try { await rm(stageRoot, { recursive: true, force: true }) } catch (error) { errors.push(error) }
      if (errors.length > 0) throw new AggregateError(errors, 'preset configuration rollback failed')
      return true
    }
    return Object.freeze({
      apply: async () => {
        if (!active || applied) throw new Error('preset configuration transaction is not applicable')
        applied = true
        for (const config of configs) {
          await swapConfig(config.path, config.before, config.staged, stageRoot, recoveryErrors)
          changedConfigs.push(config)
        }
        for (const { name, before, fingerprint } of selectedSkills) {
          const target = join(this.skillsRoot, name)
          const current = await exists(target)
          if (!sameDirectory(before, current)) {
            throw new Error(`Skill changed after preview. Preview the preset again: ${name}`)
          }
          const staged = join(stagedSkillsRoot, name)
          const stagedDirectory = await lstat(staged)
          const change = { name, target, backup: before ? join(backupSkillsRoot, name) : undefined, installed: undefined }
          if (change.backup) await rename(target, change.backup)
          changedSkills.push(change)
          if (change.backup && await skillFingerprint(change.backup) !== fingerprint) {
            throw new Error(`Skill changed after preview. Preview the preset again: ${name}`)
          }
          await rename(staged, target)
          change.installed = stagedDirectory
        }
        return true
      },
      async commit() {
        if (!active) return false
        active = false
        // Configuration is already active and Runtime health has passed. A
        // temporary-directory cleanup problem must not turn a committed
        // Preset into an impossible partial rollback.
        await rm(stageRoot, { recursive: true, force: true }).catch(() => {})
        return true
      },
      rollback,
    })
  }

  forgetPlan(id) {
    return this.plans.delete(id)
  }
}
