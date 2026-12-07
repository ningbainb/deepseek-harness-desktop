import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { link, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { calendar, skillDraft } from '../src/calendar-skill.ts'
import * as utilityKit from '../src/index.ts'
import { requireDistinctPaths, safePath } from '../src/paths.ts'
import { joinVolumes, parseManifest, splitVolumes } from '../src/volumes.ts'
import { UtilityWorker } from '../src/worker.ts'
import { Workspace } from '../src/workspace.ts'
import { strToU8, zipSync } from 'fflate'

const { utilityTool } = utilityKit

const bytes = text => new TextEncoder().encode(text)

async function fixture(t) {
  const directory = await mkdtemp(fileURLToPath(new URL('./.fixture-', import.meta.url)))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return realpath(directory)
}

test('the calendar preview service serializes events without workspace services', async t => {
  const ctx = new Context()
  const plugin = ctx.plugin({ apply: utilityKit.apply })
  t.after(() => plugin.dispose())
  await plugin

  const preview = ctx.get('utilityKitCalendarPreview', false)
  assert.equal(typeof preview, 'function')
  const ics = preview([
    { summary: '会议,复核', start: '2027-01-01T01:03+08:00', description: 'Bring agenda.\r\nConfirm owners.', location: 'Building A, Room 2' },
    { summary: '休假', start: '2028-02-29', end: '2028-03-01' },
  ], '项目复核.ICS')
  assert.match(ics, /SUMMARY:会议\\,复核\r\n/u)
  assert.match(ics, /DTSTART:20261231T170300Z\r\n/u)
  assert.match(ics, /DESCRIPTION:Bring agenda\.\\nConfirm owners\.\r\n/u)
  assert.match(ics, /LOCATION:Building A\\, Room 2\r\n/u)
  assert.match(ics, /DTSTART;VALUE=DATE:20280229\r\nDTEND;VALUE=DATE:20280301\r\n/u)
  for (const filename of ['../review.ics', 'dir\\review.ics', 'review.txt', 'NUL.ics', '所'.repeat(79) + '.ics']) {
    assert.throws(() => preview([{ summary: '会议', start: '2027-01-01' }], filename), /filename|path/u)
  }
})

async function epubPreview(t) {
  const ctx = new Context()
  const plugin = ctx.plugin({ apply: utilityKit.apply })
  t.after(() => plugin.dispose())
  await plugin
  const preview = ctx.get('utilityKitEpubPreview', false)
  assert.ok(preview)
  return preview
}

const sampleBook = { title: 'Field notes', chapters: [{ title: 'First chapter', body: 'Check <map> & record notes.' }] }

test('the EPUB preview renders and unpacks the actual artifact without workspace services', async t => {
  const preview = await epubPreview(t)
  const signal = new AbortController().signal
  const archive = await preview.generate(sampleBook, 'notes.epub', signal)
  const original = archive.slice()
  const entries = await preview.unpack(archive, signal)
  assert.deepEqual(archive, original)
  const text = path => new TextDecoder().decode(entries.find(entry => entry.path === path)?.bytes)
  assert.equal(text('mimetype'), 'application/epub+zip')
  assert.match(text('META-INF/container.xml'), /OEBPS\/content\.opf/u)
  assert.match(text('OEBPS/content.opf'), /Field notes/u)
  assert.match(text('OEBPS/content.opf'), /Anonymous/u)
  assert.match(text('OEBPS/content.opf'), /zh-CN/u)
  assert.match(text('OEBPS/chapter-1.xhtml'), /Check &lt;map&gt; &amp; record notes\./u)
})

test('the EPUB preview applies its smaller evaluation limits and portable filename rules', async t => {
  const preview = await epubPreview(t)
  const signal = new AbortController().signal
  await assert.rejects(preview.generate(sampleBook, 'folder/notes.epub', signal), /filename/u)
  const chapter = sampleBook.chapters[0]
  await assert.rejects(preview.generate({ ...sampleBook, chapters: Array(5).fill(chapter) }, undefined, signal), /chapter/u)
  await assert.rejects(preview.generate({ ...sampleBook, chapters: [{ ...chapter, body: 'a'.repeat(4097) }] }, undefined, signal), /chapter/u)
  await assert.rejects(preview.generate({ ...sampleBook, chapters: Array(4).fill({ ...chapter, body: '书'.repeat(1500) }) }, undefined, signal), /16 KiB/u)
})

test('the EPUB preview stops an aborted worker request and accepts a later request', async t => {
  const preview = await epubPreview(t)
  const controller = new AbortController()
  const pending = preview.generate(sampleBook, undefined, controller.signal)
  await Promise.resolve()
  controller.abort(new Error('cancel preview'))
  await assert.rejects(pending, /cancel preview/u)
  const archive = await preview.generate(sampleBook, undefined, new AbortController().signal)
  await assert.rejects(preview.unpack(archive, controller.signal), /cancel preview/u)
  assert.ok(archive.byteLength > 0)
})

test('ICS emits RFC 5545 UTC and DATE values, UTF-8 folding and escaped text', () => {
  const summary = '中文会议'.repeat(15)
  const output = calendar([
    { summary, start: '2026-12-02T09:30:05+08:00', end: '2026-12-02T10:00:00+08:00', description: '第一行\r\n下一行,；;\\' },
    { summary: '休假', start: '2028-02-29', end: '2028-03-01' },
  ], new Date('2026-01-01T00:00:00Z'))
  assert.ok(output.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'))
  assert.ok(output.endsWith('END:VCALENDAR\r\n'))
  assert.equal(output.replaceAll('\r\n', '').includes('\n'), false)
  for (const line of output.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75)
  const unfolded = output.replaceAll('\r\n ', '')
  assert.ok(unfolded.includes(`SUMMARY:${summary}\r\n`))
  assert.ok(unfolded.includes('DESCRIPTION:第一行\\n下一行\\,；\\;\\\\\r\n'))
  assert.ok(unfolded.includes('DTSTART:20261202T013005Z\r\nDTEND:20261202T020000Z\r\n'))
  assert.ok(unfolded.includes('DTSTART;VALUE=DATE:20280229\r\nDTEND;VALUE=DATE:20280301\r\n'))
  assert.equal(new Set(unfolded.match(/^UID:.+$/gmu)).size, 2)
  assert.equal(unfolded.match(/DTSTAMP:20260101T000000Z/gu).length, 2)
  for (const start of ['2026-02-29', '2026-12-02T09:30', '2026-12-02\r\nX:foo']) {
    assert.throws(() => calendar([{ summary: 'check', start }]))
  }
  assert.throws(() => calendar([{ summary: 'check', start: '2026-12-02', end: '2026-12-02T10:00:00Z' }]), /same date/u)
  assert.match(calendar([{ summary: 'historical event', start: '0001-01-01' }]), /DTSTART;VALUE=DATE:00010101\r\n/u)
  assert.match(calendar([{ summary: 'historical event', start: '1969-07-20T20:17:40Z' }]), /DTSTART:19690720T201740Z\r\n/u)
})

test('SKILL draft has matching directory and plain YAML strings', () => {
  const draft = skillDraft({ name: '123', description: "中文：check 'quotes' # literal", body: '## 操作\r\n\r\n1. 执行。' })
  assert.equal(draft.path, '123/SKILL.md')
  assert.equal(draft.text, "---\nname: '123'\ndescription: '中文：check ''quotes'' # literal'\n---\n\n## 操作\n\n1. 执行。\n")
  for (const name of ['bad--name', 'Uppercase', '../escape', 'x'.repeat(65)]) {
    assert.throws(() => skillDraft({ name, description: 'draft', body: 'Use the draft.' }))
  }
  assert.throws(() => skillDraft({ name: 'draft', description: 'first\nextra: field', body: '# Draft' }))
})

test('reads exported skill drafts as one Markdown file and rejects unrelated archive entries', async t => {
  const directory = await fixture(t)
  const archive = join(directory, 'sample-draft.zip')
  const input = { name: 'sample-draft', description: 'Local archive fixture', body: 'Follow the local checklist.' }
  const expected = skillDraft(input)
  await writeFile(archive, utilityKit.buildSkillDraftArchive(input))
  const draft = await utilityKit.readSkillDraftArchive(archive)
  assert.equal(draft.name, input.name)
  assert.equal(new TextDecoder().decode(draft.manifest), expected.text)

  for (const extra of ['sample-draft/script.cmd', 'another-skill/SKILL.md']) {
    await writeFile(archive, zipSync({ [expected.path]: strToU8(expected.text), [extra]: strToU8('Unused fixture') }))
    await assert.rejects(utilityKit.readSkillDraftArchive(archive), /one SKILL\.md/u)
  }
})

test('portable path validation catches traversal, link aliases, and file-directory collisions', () => {
  assert.equal(safePath('一层\\文档.txt'), '一层/文档.txt')
  for (const path of ['../x', 'C:x', 'C:/x', '/x', '\\server\\x', 'x//y', 'x/./y', 'x/.git/config', 'x/NUL.log', 'NUL .txt', 'x/COM¹', 'x/one. ', 'one.txt:stream']) {
    assert.throws(() => safePath(path), /Unsafe/u, path)
  }
  for (const [a, b] of [['a', 'a/b'], ['a', 'A'], ['é/a', 'e\u0301/b'], ['a/x', 'A/y']]) {
    assert.throws(() => requireDistinctPaths([{ path: a, directory: false }, { path: b, directory: false }]), /Conflicting/u)
  }
  requireDistinctPaths([{ path: '目录/文件', directory: false }, { path: '目录', directory: true }])
})

test('ZIP volume manifest verifies order, paths, and changed bytes', () => {
  const original = new Uint8Array(1024 * 1024 + 4).fill(76)
  const [manifestFile, ...files] = splitVolumes('归档.zip', original, 1)
  const manifest = parseManifest(manifestFile.bytes)
  const parts = files.map(file => file.bytes)
  assert.deepEqual(joinVolumes(manifest, parts), original)
  assert.throws(() => joinVolumes(manifest, parts.toReversed()), /failed verification/u)
  assert.throws(() => joinVolumes(manifest, parts.slice(1)), /Missing/u)
  parts[0][0] ^= 1
  assert.throws(() => joinVolumes(manifest, parts), /failed verification/u)
  manifest.parts[0].name = '../part.bin'
  assert.throws(() => parseManifest(bytes(JSON.stringify(manifest))), /Invalid/u)
})

test('workspace reads regular files and exclusively creates a prevalidated output tree', async t => {
  const directory = await fixture(t)
  const workspace = await Workspace.capture(directory, () => {}, new AbortController().signal)
  await workspace.writeNewTree('交付', [{ path: '目录/空目录' }, { path: '目录/文本.txt', bytes: bytes('测试') }])
  assert.equal(await readFile(join(directory, '交付', '目录', '文本.txt'), 'utf8'), '测试')
  await assert.rejects(workspace.writeNewTree('交付', [{ path: '目录/文本.txt', bytes: bytes('overwrite') }]), { code: 'EEXIST' })
  assert.equal(await readFile(join(directory, '交付', '目录', '文本.txt'), 'utf8'), '测试')
  assert.deepEqual((await workspace.readArchiveInputs(['交付'])).map(entry => entry.path).sort(),
    ['交付', '交付/目录', '交付/目录/文本.txt', '交付/目录/空目录'].sort())
  await link(join(directory, '交付', '目录', '文本.txt'), join(directory, 'hardlink.txt'))
  await assert.rejects(workspace.readFile('hardlink.txt', 100), /links/u)
  await symlink(join(directory, '交付'), join(directory, 'junction'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(workspace.readFile('junction/目录/文本.txt', 100), /links/u)
  await assert.rejects(workspace.writeNewTree('junction/new', [{ path: 'new.txt', bytes: bytes('x') }]), /links/u)
  await assert.rejects(readFile(join(directory, '交付', 'new', 'new.txt')), { code: 'ENOENT' })
})

test('workspace snapshots reject replaced roots and clean up only their own unfinished directories', async t => {
  const directory = await fixture(t)
  const root = join(directory, 'root')
  await mkdir(root)
  const workspace = await Workspace.capture(root, () => {}, new AbortController().signal)
  await rename(root, join(directory, 'moved'))
  await mkdir(root)
  await assert.rejects(workspace.writeNewTree('output', []), /Workspace identity changed/u)
  const controller = new AbortController()
  let checks = 0
  const revoked = await Workspace.capture(root, () => {
    if (++checks === 7) controller.abort(new Error('scope revoked'))
  }, controller.signal)
  await assert.rejects(revoked.writeNewTree('output', [{ path: 'folder/file.txt', bytes: bytes('data') }]), /scope revoked/u)
  await assert.rejects(readFile(join(root, 'output')), { code: 'ENOENT' })
})

for (const edit of ['user', 'pl', undefined]) {
  test('cancelled extraction keeps external edits and removes untouched output: ' + (edit ?? 'unchanged'), async t => {
    const root = await fixture(t)
    const controller = new AbortController()
    const first = join(root, 'output', 'notes.txt')
    const second = join(root, 'output', 'later.txt')
    const workspace = await Workspace.capture(root, () => {
      if (!controller.signal.aborted && existsSync(second)) {
        if (edit !== undefined) writeFileSync(first, edit)
        controller.abort(new Error('cancelled during extraction'))
      }
    }, controller.signal)
    await assert.rejects(workspace.writeNewTree('output', [
      { path: 'notes.txt', bytes: bytes('plan') }, { path: 'later.txt', bytes: bytes('later') },
    ]), edit === undefined ? /cancelled during extraction/u : /could not be fully cleaned up/u)
    if (edit !== undefined) assert.equal(await readFile(first, 'utf8'), edit)
    else assert.equal(existsSync(join(root, 'output')), false)
    await assert.rejects(readFile(second), { code: 'ENOENT' })
  })
}

test('a live local tool delivers a file block and rejects foreign or moved sessions', async t => {
  const root = await fixture(t)
  const controller = new AbortController()
  const session = { id: 'session', header: { origin: 'user' } }
  const desktop = { principalId: 'owner', source: 'desktop' }
  let current = desktop
  let policyRoot = root
  let mode = 'read-only'
  const saves = []
  const grants = []
  const ctx = {
    sessions: { get: () => session },
    sandboxPolicy: { resolve: () => ({ mode, workspaceRoot: policyRoot }) },
    workspaceRegistry: { list: () => [{ path: root, id: 'workspace', sessionIds: [session.id] }] },
    userScope: { desktopScope: () => desktop, currentScope: () => current,
      canAccess: () => ({ allowed: true }), visibleSessions: () => [{ sessionId: session.id, createdByPrincipalId: 'owner' }] },
    attachments: { saveFile(input) {
      saves.push(input)
      return Promise.resolve({ attachmentId: 'attachment', name: input.name, bytes: input.data.byteLength })
    } },
    get(name) {
      return name === 'utilityDownloadGrants' ? { async issue(...args) { grants.push(args); return 'fixture-proof' } } : undefined
    },
  }
  const worker = new UtilityWorker()
  t.after(() => worker.dispose())
  const tool = utilityTool(ctx, worker)
  const exec = { signal: controller.signal, callId: 'fixture-call', agent: { session } }
  const request = { operation: 'skill-draft', skill: { name: 'local-skill', description: '本地草稿', body: '# 草稿' } }
  const result = await tool.execute(request, exec)
  assert.deepEqual(result.paths, ['local-skill/SKILL.md'])
  const rendered = tool.output.render(request, result)
  assert.equal(rendered[1].type, 'file')
  assert.doesNotMatch(rendered[0].text, /fixture-proof/u)
  assert.deepEqual(grants[0], [session.id, desktop.principalId, exec.callId, result.artifacts])
  assert.deepEqual(tool.output.presentationMeta(request, result), { version: 1, proof: 'fixture-proof', files: result.artifacts })
  assert.equal(saves[0].name, 'SKILL.md')
  assert.match(new TextDecoder().decode(saves[0].data), /本地草稿/u)
  await assert.rejects(tool.execute({ ...request, destination: 'output' }, exec), /permission/u)
  mode = 'workspace-write'
  await tool.execute({ ...request, destination: 'drafts' }, exec)
  assert.match(await readFile(join(root, 'drafts/local-skill/SKILL.md'), 'utf8'), /# 草稿/u)
  await assert.rejects(tool.execute({ ...request, destination: 'drafts' }, exec), /already exists/u)
  assert.equal(saves.length, 2)
  current = { ...desktop, source: 'device' }
  await assert.rejects(tool.execute(request, exec), /owner/u)
  current = desktop
  policyRoot = join(root, 'elsewhere')
  await assert.rejects(tool.execute(request, exec), /permission/u)
})

test('parser starts on demand, transfers buffers and terminates on idle, abort and dispose', async t => {
  const worker = new UtilityWorker(30)
  t.after(() => worker.dispose())
  const work = () => ({ kind: 'split', name: 'test.zip', bytes: bytes('PK archive fixture'), volumeMiB: 1 })
  assert.equal(worker.worker, undefined)
  const request = work()
  const reply = await worker.run(request, new AbortController().signal)
  assert.equal(request.bytes.byteLength, 0)
  assert.equal(reply.files.length, 2)
  const first = worker.worker
  await delay(120)
  assert.equal(worker.worker, undefined)
  assert.equal(first.threadId, -1)
  const controller = new AbortController()
  const interrupted = worker.run(work(), controller.signal)
  await Promise.resolve()
  controller.abort(new Error('cancel fixture'))
  await assert.rejects(interrupted, /cancel fixture/u)
  assert.equal(worker.worker, undefined)
  await worker.run(work(), new AbortController().signal)
  await worker.dispose()
  await assert.rejects(worker.run(work(), new AbortController().signal), /unavailable/u)
})
