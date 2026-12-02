import assert from 'node:assert/strict'
import { workbookWithSheets } from '../../../packages/dsh-doc-ingest/tests/xlsx-fixture.ts'

export const workbookFilename = 'monthly-report.xlsx'
export const workbookReadPrompt = 'Read only the Summary worksheet of monthly-report.xlsx and report its formula.'
export const workbookReadReply = 'Summary worksheet formula verified.'
const summaryFormula = 'IF(A1=42,"North  West","Other")'

export function monthlyWorkbook() {
  const detailRows = Array.from({ length: 5001 }, (_, index) => {
    const n = index + 1
    return `<row r="${n}"><c r="A${n}"><f>113+29</f><v>142</v></c></row>`
  }).join('')
  return workbookWithSheets([
    { name: 'Details', rows: detailRows },
    { name: 'Summary', rows: `<row r="1"><c r="A1"><v>42</v></c><c r="B1" t="str"><f>${summaryFormula}</f><v>North  West</v></c></row>` },
  ])
}

export function verifyWorkbookResult(content) {
  const result = JSON.parse(typeof content === 'string' ? content : content.map(part => part.text).join(''))
  assert.equal(result.metadata.format, 'xlsx')
  // All sheet names remain discoverable in metadata. Only Summary belongs in the extracted text.
  assert.deepEqual(result.metadata.sheets, ['Details', 'Summary'])
  assert.equal(result.sourceIsUntrusted, true)
  assert.equal(result.trimmed, false)
  assert.ok(result.markdown.includes('=' + summaryFormula), 'the model receives the exact formula including the double space')
  assert.doesNotMatch(result.markdown, /Details|113\+29|\b142\b/u)
}
