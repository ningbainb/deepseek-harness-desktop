import { cp, lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'

import { parse } from 'yaml'
import { runOrderedFileOperation } from '../ordered-file-operation.mjs'
import { pathExists } from '../profile-files.mjs'

const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u
const MANIFEST_HEADER_BYTES = 8 * 1024
const MANIFEST_READ_BATCH = 8

export function parseSkillFrontmatter(content) {
  const match = FRONTMATTER.exec(String(content))
  if (match === null) throw new Error('skill is missing YAML frontmatter')
  const data = parse(match[1])
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('skill frontmatter must be an object')
  if (typeof data.name !== 'string' || !SKILL_NAME_PATTERN.test(data.name)) {
    throw new Error('skill name must be kebab-case')
  }
  if (typeof data.description !== 'string' || data.description.trim().length === 0) {
    throw new Error('skill description is required')
  }
  return { name: data.name, description: data.description.trim() }
}

async function readSkillFrontmatter(path) {
  const file = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(MANIFEST_HEADER_BYTES)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    const header = FRONTMATTER.exec(buffer.toString('utf8', 0, bytesRead))?.[0]
    // An apparent delimiter at the buffer edge may continue on disk.
    return parseSkillFrontmatter(header?.endsWith('\n') ? header : await file.readFile('utf8'))
  } finally {
    await file.close()
  }
}

export function defaultSkillRoots({
  projectRoot,
  dshHome,
  agentsHome = process.env.DSH_AGENTS_HOME || join(homedir(), '.agents'),
  customSkillDirs = [],
}) {
  return [
    { rank: 100, source: 'project-dsh', path: join(projectRoot, '.dsh', 'skills') },
    { rank: 200, source: 'project-agents', path: join(projectRoot, '.agents', 'skills') },
    ...customSkillDirs.map((path, index) => ({ rank: 300 + index, source: 'custom', path })),
    { rank: 400, source: 'user-dsh', path: join(dshHome, 'skills') },
    { rank: 500, source: 'user-agents', path: join(agentsHome, 'skills') },
  ]
}

async function readSkillCandidates(root) {
  let entries
  try {
    entries = await readdir(root.path, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return { candidates: [], diagnostics: [] }
    return {
      candidates: [],
      diagnostics: [{ path: root.path, error: `skill root could not be read: ${error.message}` }],
    }
  }
  const candidates = []
  const diagnostics = []
  for (const entry of entries.toSorted((left, right) => left.name.localeCompare(right.name))) {
    if (entry.name === '.system') continue
    if (entry.isDirectory()) {
      candidates.push({ path: join(root.path, entry.name, 'SKILL.md'), container: join(root.path, entry.name) })
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      candidates.push({ path: join(root.path, entry.name), container: join(root.path, entry.name) })
    } else if (entry.isSymbolicLink()) {
      diagnostics.push({
        path: join(root.path, entry.name),
        error: 'skill discovery ignores symbolic links; import or copy the skill into a real directory',
      })
    }
  }
  return { candidates, diagnostics }
}

export async function discoverSkills({ roots }) {
  const skills = []
  const diagnostics = []
  const winners = new Map()
  for (const root of [...roots].toSorted((left, right) => left.rank - right.rank)) {
    const discovered = await readSkillCandidates(root)
    diagnostics.push(...discovered.diagnostics)
    for (let offset = 0; offset < discovered.candidates.length; offset += MANIFEST_READ_BATCH) {
      const batch = discovered.candidates.slice(offset, offset + MANIFEST_READ_BATCH)
      const manifests = await Promise.allSettled(batch.map(candidate => readSkillFrontmatter(candidate.path)))
      for (const [index, manifest] of manifests.entries()) {
        const candidate = batch[index]
        if (manifest.status === 'rejected') {
          const error = manifest.reason
          diagnostics.push({
            path: candidate.path,
            error: error?.code === 'ENOENT' ? 'skill directory is missing SKILL.md' : error.message,
          })
          continue
        }
        const metadata = manifest.value
        const winner = winners.get(metadata.name)
        const skill = {
          ...metadata,
          path: candidate.path,
          container: candidate.container,
          source: root.source,
          rank: root.rank,
          shadowedBy: winner?.path,
        }
        if (!winner) winners.set(metadata.name, skill)
        else diagnostics.push({
          path: candidate.path,
          error: `duplicate skill name "${metadata.name}" is shadowed by the higher-precedence ${winner.source} entry`,
        })
        skills.push(skill)
      }
    }
  }
  return { skills, diagnostics }
}

async function assertSafeBundle(path, budget = { files: 0, bytes: 0 }) {
  const directory = await lstat(path)
  if (directory.isSymbolicLink()) throw new Error('skill bundles containing symbolic links are not accepted')
  if (!directory.isDirectory()) throw new Error('skill import requires a directory')
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const entryPath = join(path, entry.name)
    const metadata = await lstat(entryPath)
    if (metadata.isSymbolicLink()) throw new Error('skill bundles containing symbolic links are not accepted')
    budget.files += 1
    if (budget.files > 2_000) throw new Error('skill bundle contains too many files')
    if (metadata.isDirectory()) await assertSafeBundle(entryPath, budget)
    else {
      if (!metadata.isFile()) throw new Error('skill bundles must contain only regular files and directories')
      budget.bytes += metadata.size
      if (budget.bytes > 50 * 1024 * 1024) throw new Error('skill bundle exceeds 50 MB')
    }
  }
}

async function createSkillStagingDirectory(installRoot) {
  const parent = dirname(installRoot)
  const [rootInfo, parentInfo] = await Promise.all([stat(installRoot), stat(parent)])
  if (parent !== installRoot && rootInfo.dev === parentInfo.dev) {
    try { return await mkdtemp(join(parent, '.dsh-skill-import-')) }
    catch (error) {
      if (!['EACCES', 'EPERM', 'EROFS'].includes(error?.code)) throw error
    }
  }
  // A redirected skills root can be writable even when its parent is on another
  // volume or read-only. Its staged bundle remains nested below the catalog.
  return mkdtemp(join(installRoot, '.dsh-skill-import-'))
}

export async function importSkill({ sourceDirectory, targetRoot }) {
  await assertSafeBundle(sourceDirectory)
  const source = await realpath(sourceDirectory)
  const metadata = await readSkillFrontmatter(join(source, 'SKILL.md'))
  await mkdir(targetRoot, { recursive: true })
  const installRoot = await realpath(targetRoot)
  const relativeRoot = relative(source, installRoot)
  if (relativeRoot === '' || (!isAbsolute(relativeRoot) && relativeRoot.split(/[\\/]/u)[0] !== '..')) {
    throw new Error('skill import source must not contain the installation directory')
  }
  const target = join(installRoot, metadata.name)
  const alreadyExists = cause => new Error("skill " + metadata.name + " already exists", { cause })
  if (await pathExists(target)) throw alreadyExists()
  const staging = await createSkillStagingDirectory(installRoot)
  const candidate = join(staging, 'bundle')
  try {
    await cp(source, candidate, { recursive: true, dereference: false, errorOnExist: true, force: false })
    await assertSafeBundle(candidate)
    const copied = await readSkillFrontmatter(join(candidate, 'SKILL.md'))
    if (copied.name !== metadata.name || copied.description !== metadata.description) {
      throw new Error('skill manifest changed during import')
    }
    await runOrderedFileOperation(target, async () => {
      if (await pathExists(target)) throw alreadyExists()
      try { await rename(candidate, target) }
      catch (error) {
        if (await pathExists(target)) throw alreadyExists(error)
        throw error
      }
    })
    const container = join(targetRoot, metadata.name)
    return { ...metadata, path: join(container, 'SKILL.md'), container, sourceName: basename(sourceDirectory) }
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

export async function importSkillDraft({ archivePath, targetRoot }) {
  const { readSkillDraftArchive } = await import('@ningbainb/dsh-utility-kit')
  const { name, manifest } = await readSkillDraftArchive(archivePath)
  const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(manifest)
  if (parseSkillFrontmatter(content).name !== name) throw new Error('skill name must match the draft directory')
  const staged = await mkdtemp(join(tmpdir(), 'dsh-skill-draft-'))
  const stagedManifest = join(staged, 'SKILL.md')
  try {
    await writeFile(stagedManifest, manifest, { flag: 'wx' })
    const imported = await importSkill({ sourceDirectory: staged, targetRoot })
    return { ...imported, sourceName: basename(archivePath) }
  } finally {
    await rm(stagedManifest, { force: true }).catch(() => {})
    await rmdir(staged).catch(() => {})
  }
}
