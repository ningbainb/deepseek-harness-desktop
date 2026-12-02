import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { normalizeWorkbookDraft } from '../src/core/office-drafts.ts'
import { exportWorkbook, officeFilename } from '../src/client/office-export.ts'
import { artifactTranscript } from '../src/client/artifact-transcript.ts'
import type { ChatSnapshot } from '../src/client/sdk-adapter.ts'

describe('editable Excel download', () => {
  it('writes native formulas and validation, preserving formula-like text as a literal', () => {
    const draft = normalizeWorkbookDraft({
      title: ' Budget ',
      rows: [
        [{ text: 'Quarter' }, { text: 'Net' }, { text: '=untrusted()' }],
        [{ text: 'Q1' }, { number: 12.5 }, { boolean: true }],
        [{ text: 'Total' }, { formula: '=SUM(B2:B2)+2' }],
      ],
      validations: [{ range: 'A2:A4', choices: ['Q1', 'Q2 & rest'] }],
    })
    const archive = unzipSync(exportWorkbook(draft))
    const workbook = strFromU8(archive['xl/workbook.xml'])
    const worksheet = strFromU8(archive['xl/worksheets/sheet1.xml'])
    expect(draft.title).toBe('Budget')
    expect(workbook).toContain('fullCalcOnLoad="1"')
    expect(worksheet).toContain('<c r="C1" t="inlineStr"><is><t xml:space="preserve">=untrusted()</t>')
    expect(worksheet).toContain('<c r="B2"><v>12.5</v></c>')
    expect(worksheet).toContain('<c r="C2" t="b"><v>1</v></c>')
    expect(worksheet).toContain('<c r="B3"><f>SUM(B2:B2)+2</f></c>')
    expect(worksheet).toContain('<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="A2:A4"><formula1>"Q1,Q2 &amp; rest"</formula1>')
    expect(Object.keys(archive)).toHaveLength(5)
    expect(officeFilename('NUL.txt', 'xlsx')).toBe('_NUL.txt.xlsx')
    for (const extension of ['docx', 'xlsx'] as const) {
      const title = '\u{20000}'.repeat(80)
      expect(officeFilename(title, extension)).toBe('\u{20000}'.repeat(62) + '.' + extension)
    }
  })

  it('keeps distinct literal dropdown labels when a worksheet value includes padding', () => {
    const draft = {
      title: 'Inventory', rows: [[{ text: ' A01 ' }]],
      validations: [{ range: 'A1:A3', choices: [' A01 ', 'A01'] }],
    }
    const archive = unzipSync(exportWorkbook(draft))
    const sheet = strFromU8(archive['xl/worksheets/sheet1.xml'])
    expect(sheet).toContain('xml:space="preserve"> A01 </t>')
    expect(sheet).toContain('<formula1>Dropdown_1</formula1>')
    expect(strFromU8(archive['xl/workbook.xml'])).toContain('<definedName name="Dropdown_1">Dropdowns!$A$1:$B$1</definedName>')
    const choices = strFromU8(archive['xl/worksheets/sheet2.xml'])
    expect(choices).toContain('<c r="A1" t="inlineStr"><is><t xml:space="preserve"> A01 </t>')
    expect(choices).toContain('<c r="B1" t="inlineStr"><is><t xml:space="preserve">A01</t>')
    expect(() => exportWorkbook({ ...draft, validations: [{ range: 'A1', choices: ['   '] }] })).toThrow()
  })

  it('preserves literal identifiers with OOXML escape sequences sharing an underscore', () => {
    const draft = { title: 'Identifiers', rows: [[{ text: 'SKU_x0041_x0042_' }]] }
    const sheet = strFromU8(unzipSync(exportWorkbook(draft))['xl/worksheets/sheet1.xml'])
    expect(sheet).toContain('xml:space="preserve">SKU_x005F_x0041_x005F_x0042_</t>')
  })

  it('rejects invalid ranges, unsafe formulas and oversized values before replay or export', () => {
    for (const formula of ['=[outside.xlsx]Sheet1!A1', '=WEBSERVICE(A1)', '=cmd|A1', '=SUM(A1', '=A1/**/2', '=ZZZ1', '=2 2', '=A1:B2', 'A1']) {
      expect(() => normalizeWorkbookDraft({ title: 'Budget', rows: [[{ formula }]] })).toThrow()
    }
    for (const range of ['A3:A2', 'A1:ZZZ1', 'A0', 'A2001', 'A1 A2']) {
      expect(() => normalizeWorkbookDraft({ title: 'Budget', rows: [[{ number: 4 }]], validations: [{ range, choices: ['yes'] }] })).toThrow()
    }
    expect(() => normalizeWorkbookDraft({ title: 'Budget', rows: [[{ text: 'x'.repeat(4097) }]] })).toThrow()
    expect(() => normalizeWorkbookDraft({ title: 'Budget', rows: [[{ number: 4, formula: '=1' }]] })).toThrow()
    expect(() => normalizeWorkbookDraft({ title: 'Budget', rows: [[{ number: 4 }]], validations: [{ range: 'A1', choices: ['a,b'] }] })).toThrow()
  })

  it('replays only successful and completed workbook drafts', () => {
    const draft = { title: 'Budget', rows: [[{ number: 1 }]] }
    const closed = { turn: 2, status: 'closed' }
    const open = { turn: 3, status: 'open' }
    const tool = (name: string, turn: typeof closed, meta: unknown, isError = false) => ({
      kind: 'tool-call', location: { kind: 'step', turn },
      data: { root: { kind: 'result', callId: name + turn.turn, name, seq: 1, subCalls: [], meta, isError } },
    })
    const snapshot = { nodes: new Map<string, unknown>([
      ['tail-2', { kind: 'turn-tail', location: { kind: 'turn', turn: closed } }],
      ['tail-3', { kind: 'turn-tail', location: { kind: 'turn', turn: open } }],
      ['xlsx-2', tool('create_xlsx', closed, draft)],
      ['xlsx-3', tool('create_xlsx', open, draft)],
      ['fake', tool('mcp__other', closed, draft)],
      ['failed', tool('create_xlsx', closed, { title: 'Budget', rows: [[{ number: 1 }]] }, true)],
    ]) } as unknown as ChatSnapshot
    expect([...artifactTranscript(snapshot).officeDrafts]).toEqual([[2, [{ callId: 'create_xlsx2', draft }]]])
  })
})

