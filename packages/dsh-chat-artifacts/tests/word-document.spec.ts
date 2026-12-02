import { selectWordDocumentSections, splitWordDocumentSections } from '../src/core/word-document.ts'
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { artifactTranscript } from '../src/client/artifact-transcript.ts'
import type { ChatSnapshot } from '../src/client/sdk-adapter.ts'
import { exportWordDocument, wordDocumentFilename } from '../src/client/word-export.ts'

const draft = { title: '交付纪要', body: '# Decision\nContent for the document.' }

function snapshot(status: 'closed' | 'open', result: { name: string; isError?: boolean; meta: unknown }): ChatSnapshot {
  const turn = { turn: 4, status }
  return { nodes: new Map([
    ['tail', { kind: 'turn-tail', location: { kind: 'turn', turn } }],
    ['tool', {
      kind: 'tool-call', location: { kind: 'step', turn },
      data: { root: { kind: 'result', callId: 'call-a', seq: 5, subCalls: [], ...result } },
    }],
  ]) } as unknown as ChatSnapshot
}

describe('Word document in a conversation', () => {
  it('recovers the downloadable draft from a completed tool result in its turn', () => {
    const transcript = artifactTranscript(snapshot('closed', { name: 'create_docx', meta: draft }))
    expect(transcript.documents.get(4)).toEqual([{ callId: 'call-a', draft }])
    expect(transcript.documents.get(5)).toBeUndefined()
  })

  it('rejects unfinished, unrelated, failed and invalid results', () => {
    const cases = [
      snapshot('open', { name: 'create_docx', meta: draft }),
      snapshot('closed', { name: 'other_tool', meta: draft }),
      snapshot('closed', { name: 'create_docx', isError: true, meta: draft }),
      snapshot('closed', { name: 'create_docx', meta: { ...draft, body: 'broken\u0000text' } }),
    ]
    for (const chat of cases) expect(artifactTranscript(chat).documents.size).toBe(0)
  })
})

describe('editable Word download', () => {
  it('carries Word-native styles and escaped Unicode text in a self-contained package', () => {
    const archive = unzipSync(exportWordDocument({
      title: '计划 & 复核',
      body: '# Decision\n\n## Scope\n### Evidence\n  Costs < revenue\t& no external links',
    }))
    expect(Object.keys(archive).sort()).toEqual([
      '[Content_Types].xml', '_rels/.rels', 'word/_rels/document.xml.rels', 'word/document.xml', 'word/styles.xml',
    ])
    const document = strFromU8(archive['word/document.xml'])
    expect(document).toMatch(/<w:pStyle w:val="Title"\/>.*计划 &amp; 复核/u)
    expect(document).toMatch(/<w:pStyle w:val="Heading1"\/>.*Decision/u)
    expect(document).toMatch(/<w:pStyle w:val="Heading2"\/>.*Scope/u)
    expect(document).toMatch(/<w:pStyle w:val="Heading3"\/>.*Evidence/u)
    expect(document).toContain('<w:t xml:space="preserve">  Costs &lt; revenue</w:t><w:tab/><w:t xml:space="preserve">&amp; no external links</w:t>')
    expect(strFromU8(archive['word/styles.xml'])).toContain('w:styleId="Title"')
    expect(strFromU8(archive['_rels/.rels'])).toContain('Target="word/document.xml"')
    expect(strFromU8(archive['word/_rels/document.xml.rels'])).toContain('Target="styles.xml"')
  })

  it('supplies a single DOCX extension and avoids Windows device filenames', () => {
    expect(wordDocumentFilename('复核 / 稿件.DOCX')).toBe('复核 - 稿件.docx')
    expect(wordDocumentFilename('NUL.txt')).toBe('_NUL.txt.docx')
  })
})

describe('reviewed Word draft', () => {
  it('keeps the reviewed sections in order and omits declined sections from the editable file', () => {
    const reviewed = { title: 'Proposal', body: 'Introduction\n\n# Scope\nBody\n## Milestone\nLater\n# Cost\nExcluded', review: true }
    const sections = splitWordDocumentSections(reviewed.body)
    expect(sections).toEqual(['Introduction', '# Scope\nBody', '## Milestone\nLater', '# Cost\nExcluded'])
    const chosen = selectWordDocumentSections(reviewed, [true, false, true, false])
    expect(chosen.body).toBe('Introduction\n## Milestone\nLater')
    const archive = unzipSync(exportWordDocument(chosen))
    expect(strFromU8(archive['word/document.xml'])).toContain('Milestone')
    expect(strFromU8(archive['word/document.xml'])).not.toContain('Excluded')
    expect(() => selectWordDocumentSections(reviewed, [true])).toThrow()
    expect(() => selectWordDocumentSections(reviewed, [false, false, false, false])).toThrow()
  })

  it('can reject a heading padded with a full-width space without losing the preceding section', () => {
    const reviewed = { title: '会议纪要', body: '# 已确定事项\n周五交付\n## \u3000待确认预算\n费用估算', review: true }
    const original = strFromU8(unzipSync(exportWordDocument(reviewed))['word/document.xml'])
    expect(original).toContain('<w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t xml:space="preserve">待确认预算')
    expect(splitWordDocumentSections(reviewed.body)).toEqual(['# 已确定事项\n周五交付', '## \u3000待确认预算\n费用估算'])

    const selected = selectWordDocumentSections(reviewed, [true, false])
    const exported = strFromU8(unzipSync(exportWordDocument(selected))['word/document.xml'])
    expect(exported).toContain('周五交付')
    expect(exported).not.toContain('待确认预算')
    expect(exported).not.toContain('费用估算')
  })

  it.each(['\t', '\u3000'])('reviews headings separated by %j independently', separator => {
    const reviewed = { title: 'Plan', body: '# Public\nKeep\n##' + separator + 'Private\nOmit', review: true }
    const selected = selectWordDocumentSections(reviewed, [true, false])
    expect(selected.body).toBe('# Public\nKeep')
    const xml = strFromU8(unzipSync(exportWordDocument(reviewed))['word/document.xml'])
    expect(xml).toContain('<w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t xml:space="preserve">Private')
  })

  it('supports individual paragraph review when the draft has no headings', () => {
    expect(splitWordDocumentSections('First paragraph\n\nSecond paragraph\n')).toEqual(['First paragraph', 'Second paragraph'])
  })
})
