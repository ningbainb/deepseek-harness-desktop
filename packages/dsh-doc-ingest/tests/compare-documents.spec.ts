import { describe, expect, it } from 'vitest'
import { compareDocuments } from '../src/host/compare-documents.ts'

function doc(markdown: string) {
  return { markdown, metadata: { format: 'docx' as const, sheets: [], headings: [] } }
}

describe('local document version comparison', () => {
  it('tracks separate additions, deletions and edits with line numbers and headings', () => {
    const old = doc('# Terms\nremoved\nA\n42\nB\nC')
    const next = doc('# Terms\nA\n48\nB\ninserted\nC')
    const { markdown } = compareDocuments(old, next)
    expect(markdown).toContain('added 1, removed 1, replaced 1')
    expect(markdown).toContain('Old L4 · # Terms\n- 42\nNew L3 · # Terms\n+ 48')
    expect(markdown).toContain('New L5 · # Terms\n+ inserted')
    expect(markdown).not.toContain('- A')
  })

  it('retains only changed lines inside a repeated table', () => {
    const rows = 'same\n'.repeat(15000)
    const result = compareDocuments(doc(rows + 'before\n' + rows), doc(rows + 'after\n' + rows))
    expect(result.markdown).toContain('Old L15001\n- before\nNew L15001\n+ after')
    expect(result.markdown).not.toContain('same')
    expect(compareDocuments(doc(rows), doc(rows)).markdown).toContain('No differences in extracted text')
  })

  it('refuses unreadable or excessively fragmented input', () => {
    expect(() => compareDocuments(doc(''), doc('ok'))).toThrow(/readable/)
    const pdf = { markdown: '## Page 1\nNo extractable text on this page.', metadata: { ...doc('').metadata, format: 'pdf' as const } }
    expect(() => compareDocuments(pdf, pdf)).toThrow(/readable/)
    expect(() => compareDocuments(doc('a\n'.repeat(50000)), doc('ok'))).toThrow(/Too many lines/)
  })
})
