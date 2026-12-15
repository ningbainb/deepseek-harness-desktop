import { MAX_MARKDOWN_BYTES, type DocumentResult } from '../core/types.ts'

// Match unique lines in document order (patience diff). A long run of
// repeated cells is one replacement block, never a quadratic alignment.
function unique(lines: string[]) {
  const positions = new Map<string, number>()
  lines.forEach((line, index) => {
    if (line.trim()) positions.set(line, positions.has(line) ? -1 : index)
  })
  return positions
}

function anchors(old: string[], next: string[]) {
  const before = unique(old)
  const after = unique(next)
  const tails: number[] = []
  const previous = new Int32Array(old.length).fill(-1)
  for (const [text, i] of before) {
    const j = after.get(text)
    if (i < 0 || j === undefined || j < 0) continue
    let low = 0
    let high = tails.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (after.get(old[tails[mid]])! < j) low = mid + 1
      else high = mid
    }
    if (low) previous[i] = tails[low - 1]
    tails[low] = i
  }
  const pairs = [[old.length, next.length]]
  for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i]) pairs.push([i, after.get(old[i])!])
  return pairs.reverse()
}

function linesOf(doc: DocumentResult) {
  if (!doc.markdown.trim() || doc.metadata.scannedPdf ||
    (doc.metadata.format === 'pdf' && doc.markdown.includes('No extractable text on this page.'))) {
    throw new Error('Missing readable text. Select readable pages or request separate, approved transcription first.')
  }
  if (doc.markdown.split('\n', 50001).length > 50000) {
    throw new Error('Too many lines to compare. Select fewer pages, a section or one worksheet.')
  }
  return doc.markdown.split('\n')
}

function location(lines: string[]) {
  let cursor = 0
  let heading = ''
  return (start: number, end: number) => {
    if (start === end) return ''
    while (cursor <= start) {
      const text = lines[cursor++]
      if (/^#{1,6}\s/u.test(text)) heading = text.slice(0, 160)
    }
    return 'L' + (start + 1) + (end > start + 1 ? '-' + end : '') + (heading ? ' · ' + heading : '')
  }
}

export function compareDocuments(before: DocumentResult, after: DocumentResult): DocumentResult {
  const old = linesOf(before)
  const next = linesOf(after)
  const oldLocation = location(old)
  const newLocation = location(next)
  const blocks: string[] = []
  let size = 0
  let removed = 0
  let added = 0
  let changed = 0
  let a = 0
  let b = 0
  for (const [i, j] of anchors(old, next)) {
    let x = i
    let y = j
    while (a < x && b < y && old[a] === next[b]) { a++; b++ }
    while (a < x && b < y && old[x - 1] === next[y - 1]) { x--; y-- }
    if (a < x || b < y) {
      if (a === x) added++
      else if (b === y) removed++
      else changed++
      const block = [
        ...(a < x ? ['Old ' + oldLocation(a, x), ...old.slice(a, x).map(line => '- ' + line)] : []),
        ...(b < y ? ['New ' + newLocation(b, y), ...next.slice(b, y).map(line => '+ ' + line)] : []),
      ].join('\n')
      size += Buffer.byteLength(block) + 2
      if (size > MAX_MARKDOWN_BYTES - 512) throw new Error('Too many changes. Compare a smaller selection.')
      blocks.push(block)
    }
    a = i + 1
    b = j + 1
  }
  const scope = 'Redacted extracted text only. L numbers refer to lines in each selected Markdown, not physical page or cell numbers. Layout, images and hidden content are not compared.'
  const summary = blocks.length
    ? 'Change blocks: added ' + added + ', removed ' + removed + ', replaced ' + changed + '.'
    : 'No differences in extracted text.'
  return { metadata: after.metadata, markdown: [summary, scope, ...blocks].join('\n\n') }
}
