import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readDocument } from '../src/host/document.ts'
import { runParseWorker } from '../src/host/worker.ts'
import { pdfWithStreams } from './pdf-fixture.ts'

vi.mock('../src/host/worker.ts', () => ({ runParseWorker: vi.fn(async () => ({
  metadata: { format: 'rtf', headings: [], sheets: [] }, markdown: 'fixture extraction',
})) }))

let parent: string | undefined
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
  if (parent) await rm(parent, { recursive: true, force: true })
})

describe('parse result cache', () => {
  it('reuses results only for the same verified bytes, scope and selection', async () => {
    parent = await realpath(await mkdtemp(join(tmpdir(), 'dsh-parse-cache-')))
    const home = join(parent, 'home')
    const workspace = join(parent, 'workspace')
    const otherWorkspace = join(parent, 'other')
    await Promise.all([mkdir(home), mkdir(workspace), mkdir(otherWorkspace)])
    vi.stubEnv('DSH_HOME', home)
    const filename = 'document.rtf'
    const first = '{\\rtf1 first}'
    await writeFile(join(workspace, filename), first)
    await writeFile(join(otherWorkspace, filename), first)
    await readDocument(workspace, filename)
    expect(await readDocument(workspace, filename)).toEqual({
      metadata: { format: 'rtf', headings: [], sheets: [] }, markdown: 'fixture extraction',
    })
    expect(runParseWorker).toHaveBeenCalledTimes(1)
    await readDocument(workspace, filename, { section: 'Heading' })
    await readDocument(otherWorkspace, filename)
    await writeFile(join(workspace, filename), '{\\rtf1 other}')
    await readDocument(workspace, filename)
    expect(runParseWorker).toHaveBeenCalledTimes(4)
    const files = await readdir(join(home, 'document-parse-cache-v1'))
    expect(files).toHaveLength(4)
    expect(files.every(file => /^[a-f0-9]{64}\.json$/u.test(file))).toBe(true)
  })

  it('reparses a PDF page selection cached by the previous parser', async () => {
    parent = await realpath(await mkdtemp(join(tmpdir(), 'dsh-pdf-cache-')))
    vi.stubEnv('DSH_HOME', parent)
    const bytes = pdfWithStreams(['', ''])
    const directory = join(parent, 'document-parse-cache-v1')
    await mkdir(directory)
    await writeFile(join(parent, 'report.pdf'), bytes)
    const oldKey = createHash('sha256').update(JSON.stringify([parent, 'pdf', false, '2', null, null]))
      .update('\0').update(bytes).digest('hex')
    await writeFile(join(directory, oldKey + '.json'), JSON.stringify({
      metadata: { format: 'pdf', headings: [], sheets: [] }, markdown: 'Old page extraction',
    }))
    await readDocument(parent, 'report.pdf', { pages: '2' })
    expect(runParseWorker).toHaveBeenCalledTimes(1)
  })
})
