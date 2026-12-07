import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import {
  defaultSkillRoots,
  discoverSkills,
  importSkill,
  importSkillDraft,
  parseSkillFrontmatter,
} from '../src/extensions/skills.mjs'

const validSkill = (name, description = 'A useful skill') => `---\nname: ${name}\ndescription: ${description}\n---\n\n# Instructions\n`

test('skill frontmatter requires kebab-case name and a description', () => {
  assert.deepEqual(parseSkillFrontmatter(validSkill('good-skill')), {
    name: 'good-skill',
    description: 'A useful skill',
  })
  assert.throws(() => parseSkillFrontmatter(validSkill('BadSkill')), /kebab-case/)
  assert.throws(() => parseSkillFrontmatter('no frontmatter'), /frontmatter/)
  assert.deepEqual(parseSkillFrontmatter(validSkill('chinese-description', '处理中文文档')), {
    name: 'chinese-description',
    description: '处理中文文档',
  })
})

test('skill discovery follows official root precedence and reports shadows', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-skills-'))
  try {
    const projectRoot = join(root, 'project')
    const dshHome = join(root, 'dsh-home')
    const agentsHome = join(root, 'agents-home')
    const projectSkill = join(projectRoot, '.dsh', 'skills', 'shared')
    const userSkill = join(dshHome, 'skills', 'shared')
    await mkdir(projectSkill, { recursive: true })
    await mkdir(userSkill, { recursive: true })
    await writeFile(join(projectSkill, 'SKILL.md'), validSkill('shared', 'Project copy'))
    await writeFile(join(userSkill, 'SKILL.md'), validSkill('shared', 'User copy'))
    const longDescription = '目录说明'.repeat(2_500)
    await writeFile(join(dshHome, 'skills', 'wide-header.md'), validSkill('wide-header', longDescription).replaceAll('\n', '\r\n'))
    const start = '---\nname: incomplete-header\ndescription: '
    await writeFile(join(dshHome, 'skills', 'zz-incomplete.md'), start + 'a'.repeat(8192 - start.length - 4) + '\n---suffix\n')

    const result = await discoverSkills({ roots: defaultSkillRoots({ projectRoot, dshHome, agentsHome }) })
    const entries = result.skills.filter((skill) => skill.name === 'shared')
    assert.equal(entries.length, 2)
    assert.equal(entries[0].description, 'Project copy')
    assert.equal(entries[1].shadowedBy, entries[0].path)
    assert.match(result.diagnostics[0].error, /duplicate skill name "shared".*project-dsh/u)
    assert.equal(result.skills.find(skill => skill.name === 'wide-header')?.description, longDescription)
    assert.match(result.diagnostics[1].error, /missing YAML frontmatter/u)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('skill discovery reports missing manifests and ignored symbolic-link entries', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-skill-diagnostics-'))
  try {
    const projectRoot = join(root, 'project')
    const skillRoot = join(projectRoot, '.dsh', 'skills')
    await mkdir(join(skillRoot, 'missing-manifest'), { recursive: true })
    const target = join(root, 'linked-skill')
    await mkdir(target)
    await writeFile(join(target, 'SKILL.md'), validSkill('linked-skill'))
    try {
      await symlink(target, join(skillRoot, 'linked-skill'), process.platform === 'win32' ? 'junction' : 'dir')
    } catch (error) {
      if (error?.code === 'EPERM') return context.skip('Windows symbolic-link creation requires Developer Mode')
      throw error
    }

    const result = await discoverSkills({ roots: defaultSkillRoots({
      projectRoot,
      dshHome: join(root, 'dsh-home'),
      agentsHome: join(root, 'agents-home'),
    }) })
    assert.equal(result.skills.length, 0)
    assert.ok(result.diagnostics.some((item) => /missing SKILL\.md/u.test(item.error)))
    assert.ok(result.diagnostics.some((item) => /ignores symbolic links/u.test(item.error)))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('skill import copies a valid bundle without overwriting and rejects symbolic links', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-skill-import-'))
  try {
    const source = join(root, 'source')
    const target = join(root, 'target')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'SKILL.md'), validSkill('imported-skill'))
    await writeFile(join(source, 'reference.md'), 'reference')
    const imported = await importSkill({ sourceDirectory: source, targetRoot: target })
    assert.equal(imported.name, 'imported-skill')
    assert.equal(await readFile(join(target, 'imported-skill', 'reference.md'), 'utf8'), 'reference')
    await assert.rejects(importSkill({ sourceDirectory: source, targetRoot: target }), /already exists/)

    const linkedTarget = join(root, 'linked-target')
    await mkdir(linkedTarget)
    await symlink(join(root, 'missing'), join(linkedTarget, 'imported-skill'), 'junction')
    await assert.rejects(importSkill({ sourceDirectory: source, targetRoot: linkedTarget }), /already exists/)

    const unsafe = join(root, 'unsafe')
    await mkdir(unsafe)
    await writeFile(join(unsafe, 'SKILL.md'), validSkill('unsafe-skill'))
    const outside = join(root, 'outside')
    await mkdir(outside)
    await symlink(outside, join(unsafe, 'escape'), 'junction')
    await assert.rejects(importSkill({ sourceDirectory: unsafe, targetRoot: target }), /symbolic links/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('skill import rejects a linked source and publishes one complete concurrent copy', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-skill-stage-'))
  try {
    const active = join(root, 'skills')
    const sources = ['first', 'second']
    const skill = 'shared-fixture-skill'
    for (const name of sources) {
      const sourceDirectory = join(root, name)
      await mkdir(sourceDirectory)
      await writeFile(join(sourceDirectory, 'SKILL.md'), validSkill(skill, name))
      await writeFile(join(sourceDirectory, 'reference.md'), name)
    }
    const alias = join(root, 'folder-alias')
    await symlink(join(root, sources[0]), alias, process.platform === 'win32' ? 'junction' : 'dir')
    await assert.rejects(importSkill({ sourceDirectory: alias, targetRoot: active }), /symbolic links/u)
    const attempts = await Promise.allSettled(sources.map(name => importSkill({ sourceDirectory: join(root, name), targetRoot: active })))
    const completed = attempts.filter(result => result.status === 'fulfilled')
    const rejected = attempts.filter(result => result.status === 'rejected')
    assert.equal(completed.length, 1)
    assert.equal(rejected.length, 1)
    assert.match(rejected[0].reason.message, /already exists/u)
    const winner = completed[0].value
    assert.equal(await readFile(join(winner.container, 'reference.md'), 'utf8'), winner.sourceName)
    const discovered = await discoverSkills({ roots: [{ path: active, rank: 100, source: 'fixture' }] })
    assert.deepEqual(discovered.skills.map(item => item.name), [skill])
    assert.deepEqual(discovered.diagnostics, [])
    assert.deepEqual((await readdir(root)).sort(), ['first', 'folder-alias', 'second', 'skills'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('draft ZIP import preserves the manifest and refuses a mismatched or already installed name', async () => {
  const parent = await realpath(tmpdir())
  const root = await realpath(await mkdtemp(join(parent, 'dsh-desktop-skill-draft-')))
  assert.equal(dirname(root), parent)
  try {
    const { buildSkillDraftArchive } = await import('@ningbainb/dsh-utility-kit')
    const require = createRequire(import.meta.url)
    const utilityRequire = createRequire(require.resolve('@ningbainb/dsh-utility-kit/package.json'))
    const { zipSync, strToU8 } = utilityRequire('fflate')
    const targetRoot = join(root, 'skills')
    const archivePath = join(root, 'local-fixture.zip')
    const name = 'local-draft'
    const draft = { name, description: 'Draft exported on this device', body: 'Check the fixture results.' }
    await writeFile(archivePath, buildSkillDraftArchive(draft))
    const imported = await importSkillDraft({ archivePath, targetRoot })
    assert.equal(imported.name, name)
    assert.equal(imported.description, draft.description)
    const saved = await readFile(imported.path, 'utf8')
    assert.equal(saved, `---\nname: '${name}'\ndescription: '${draft.description}'\n---\n\n${draft.body}\n`)
    await assert.rejects(importSkillDraft({ archivePath, targetRoot }), /already exists/u)

    await writeFile(archivePath, zipSync({ 'foreign-folder/SKILL.md': strToU8(saved) }))
    await assert.rejects(importSkillDraft({ archivePath, targetRoot }), /match the draft directory/u)
    assert.deepEqual(await readdir(targetRoot), [name])
    assert.equal(await readFile(imported.path, 'utf8'), saved)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
