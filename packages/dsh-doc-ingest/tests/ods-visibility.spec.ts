import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inspectDocument, readDocument } from '../src/host/document.ts'

const namespaces = ['office', 'style', 'table', 'text'].map(name =>
  `xmlns:${name}="urn:oasis:names:tc:opendocument:xmlns:${name}:1.0"`).join(' ')
const style = (name: string, display?: string, parent?: string) =>
  `<style:style style:family="table" style:name="${name}" ${parent ? `style:parent-style-name="${parent}"` : ''}>${display ? `<style:table-properties table:display="${display}"/>` : ''}</style:style>`
const sheet = (name: string, style: string, value: number) =>
  `<table:table table:name="${name}" table:style-name="${style}"><table:table-row><table:table-cell table:formula="of:=${value}+1" office:value-type="float" office:value="${value + 1}"><text:p>${value + 1}</text:p></table:table-cell></table:table-row></table:table>`
const workbook = (auto: string, common: string, tables: string, otherStyles = '') => zipSync({
  mimetype: [strToU8('application/vnd.oasis.opendocument.spreadsheet'), { level: 0 }],
  'content.xml': strToU8(`<office:document-content ${namespaces} xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2"><office:automatic-styles>${auto}</office:automatic-styles><office:body><office:spreadsheet>${tables}</office:spreadsheet></office:body></office:document-content>`),
  'styles.xml': strToU8(`<office:document-styles ${namespaces}><office:styles>${common}</office:styles><office:automatic-styles>${otherStyles}</office:automatic-styles></office:document-styles>`),
})

const bytes = workbook(
  style('Derived', undefined, 'Hidden') + style('Explicit', 'true', 'Hidden'), style('Hidden', 'false'),
  sheet('Direct', 'Hidden', 20) + sheet('Inherited', 'Derived', 30) + sheet('Visible', 'Explicit', 40),
)

let workspace: string
const filename = 'annual.ods'
beforeEach(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'dsh-ods-visibility-')))
  vi.stubEnv('DSH_HOME', workspace)
  await writeFile(join(workspace, filename), bytes)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(workspace, { recursive: true, force: true })
})

it('lists and extracts only visible ODS sheets across named and inherited table styles', async () => {
  expect((await inspectDocument(workspace, filename)).sheets).toEqual(['Visible'])
  const result = await readDocument(workspace, filename)
  expect(result.markdown).toContain('of:=40+1')
  expect(result.markdown).not.toMatch(/Direct|Inherited|20\+1|30\+1/u)
  expect((await readDocument(workspace, filename, { sheet: 'Visible' })).markdown).toContain('of:=40+1')
  expect(await readDocument(workspace, filename)).toEqual(result)
})

it.each(['Direct', 'Inherited'])('rejects an explicitly selected hidden ODS sheet %s', async sheet => {
  await expect(readDocument(workspace, filename, { sheet })).rejects.toThrow(/sheet was not found/i)
})

it('applies the table family default and uses only styles in scope for document content', async () => {
  const common = '<style:default-style style:family="table"><style:table-properties table:display="false"/></style:default-style>'
  const custom = workbook(style('Neutral') + style('Show', 'true'), common, sheet('ByDefault', 'Neutral', 50) + sheet('Exception', 'Show', 60),
    style('Show', 'false'))
  await writeFile(join(workspace, filename), custom)
  expect((await inspectDocument(workspace, filename)).sheets).toEqual(['Exception'])
  const result = await readDocument(workspace, filename)
  expect(result.markdown).toContain('of:=60+1')
  expect(result.markdown).not.toContain('of:=50+1')
})

it('ignores successful hidden-sheet reads from the previous parser cache', async () => {
  const directory = join(workspace, 'document-parse-cache-v1')
  await mkdir(directory)
  const oldKey = createHash('sha256').update(JSON.stringify([workspace, 'ods', false, null, 'Direct', null]))
    .update('\0').update(bytes).digest('hex')
  await writeFile(join(directory, oldKey + '.json'), JSON.stringify({
    metadata: { format: 'ods', headings: [], sheets: ['Direct'] }, markdown: 'of:=20+1',
  }))
  await expect(readDocument(workspace, filename, { sheet: 'Direct' })).rejects.toThrow(/sheet was not found/i)
})
