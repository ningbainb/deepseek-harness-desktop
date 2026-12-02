import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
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

it('resolves namespaced table visibility and names across the two ODS XML parts', async () => {
  const common = '<style:default-style style:family="table"><style:table-properties table:display="false"/></style:default-style>'
    + style('Published', 'true')
  const parts = unzipSync(workbook(style('Release', undefined, 'Published'), common,
    sheet('Internal', 'Unstyled', 10) + sheet('Public', 'Release', 20)))
  const alias = (part: string, pattern: RegExp, original: string, replacement: string) => {
    let xml = strFromU8(parts[part]).replace(pattern, replacement + ':')
    xml = xml.replace('xmlns:' + original + '=', 'xmlns:' + replacement + '=')
    parts[part] = strToU8(xml)
  }
  alias('styles.xml', /office:(?=[a-z])/gu, 'office', 'o')
  alias('styles.xml', /style:(?=[a-z])/gu, 'style', 's')
  alias('styles.xml', /table:(?=display)/gu, 'table', 'tbl')
  const styleUri = 'urn:oasis:names:tc:opendocument:xmlns:style:1.0'
  parts['styles.xml'] = strToU8(strFromU8(parts['styles.xml'])
    .replace(`xmlns:s="${styleUri}"`, 'xmlns:s="urn:example:other"')
    .replace(/<s:(default-style|style) /gu, `<s:$1 xmlns:s="${styleUri}" `))
  alias('content.xml', /style:(?=[a-z])/gu, 'style', 'cs')
  // Keep the structural tags read by the Office AST, but use another valid prefix for table attributes.
  parts['content.xml'] = strToU8(strFromU8(parts['content.xml'])
    .replace('xmlns:table=', 'xmlns:t="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:table=')
    .replace(/ table:(name|style-name|formula)=/gu, ' t:$1='))
  const bytes = zipSync(parts)
  await writeFile(join(workspace, filename), bytes)
  expect((await inspectDocument(workspace, filename)).sheets).toEqual(['Public'])
  const output = await readDocument(workspace, filename)
  expect(output.markdown).toContain('of:=20+1')
  expect(output.markdown).not.toMatch(/Internal|of:=10\+1|\b11\b/u)
  expect((await readDocument(workspace, filename, { sheet: 'Public' })).markdown).toContain('of:=20+1')
  for (const name of ['Internal', 'Sheet1']) {
    await expect(readDocument(workspace, filename, { sheet: name })).rejects.toThrow(/sheet was not found/i)
  }
})

it.each(['table', 'table-row', 'table-cell', 'ambiguous name'])('reports unsupported mixed ODS structure for %s', async kind => {
  const t = 'xmlns:t="urn:oasis:names:tc:opendocument:xmlns:table:1.0"'
  let hidden = sheet('Internal', 'Hidden', 10)
  let visible = sheet('Sheet1', 'Published', 20)
  if (kind === 'ambiguous name') hidden = hidden.replace('table:name=', t + ' t:name=')
  else if (kind === 'table') hidden = hidden.replace('<table:table ', '<t:table ' + t + ' ').replace('</table:table>', '</t:table>')
  else visible = visible.replace('<table:table ', '<table:table ' + t + ' ')
    .replaceAll('<table:' + kind, '<t:' + kind).replaceAll('</table:' + kind, '</t:' + kind)
  await writeFile(join(workspace, filename), workbook('', style('Hidden', 'false') + style('Published', 'true'), hidden + visible))
  await expect(readDocument(workspace, filename)).rejects.toThrow(/unsupported.*workbook structure/i)
})

it.each(['', 'parse-v2\0'])('ignores successful hidden-sheet reads from previous parser caches', async prefix => {
  const directory = join(workspace, 'document-parse-cache-v1')
  await mkdir(directory)
  const oldKey = createHash('sha256').update(prefix).update(JSON.stringify([workspace, 'ods', false, null, 'Direct', null]))
    .update('\0').update(bytes).digest('hex')
  await writeFile(join(directory, oldKey + '.json'), JSON.stringify({
    metadata: { format: 'ods', headings: [], sheets: ['Direct'] }, markdown: 'of:=20+1',
  }))
  await expect(readDocument(workspace, filename, { sheet: 'Direct' })).rejects.toThrow(/sheet was not found/i)
})
