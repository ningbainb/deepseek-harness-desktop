/** A view of an already rendered, authorized native observation. References belong to the driver. */
export interface ObservationOptions {
  query?: string
  offset?: number
  limit?: number
}
export const MAX_OBSERVATION_ROWS = 40

const nativeRef = /^(?:\[\d+\]\s|uid=[\w.-]+\s)|\[ref=[\w.-]+\]/
const landmark = /^(?:uid=[\w.-]+\s+)?(?:Window|Group|dialog|alertdialog|navigation|form|region|tabpanel|menu|toolbar|main|heading)\b/i
const metadata = /^(?:URL:|Title:|- Page (?:URL|Title):|uid=[\w.-]+ RootWebArea\b|window_id=|snapshot_id=|\(.*truncated\))/
const safetyNotice = /^[ \t]*(?:CHALLENGE:|### (?:Error|Modal state|Open tabs)|(?:- )?(?:alert|alertdialog)(?:\s|:|$))/im

/** Match only explicit native formats. Unknown output, notices and image blocks remain with their provider. */
export function projectObservation(text: string, options: ObservationOptions = {}): string {
  const query = options.query?.trim().toLowerCase() ?? ''
  const offset = Math.max(0, Math.trunc(options.offset ?? 0))
  const limit = Math.max(1, Math.min(MAX_OBSERVATION_ROWS, Math.trunc(options.limit ?? 12)))
  if ((!query && !offset && options.limit === undefined && text.length <= 1200) || safetyNotice.test(text)) return text

  const prefix = text.slice(0, 2048)
  const builtin = /^URL: /m.test(prefix)
  const desktop = /^window_id=\S+ pid=\S+ elements=\d+/m.test(prefix)
  const devtools = /^(?:uid=\S+ RootWebArea|\s*uid=\S+ (?:button|link|textbox))\b/im.test(prefix)
  const playwright = /(?:^### Snapshot\b|^\s*- [^\n]{1,240}\[ref=[\w.-]+\])/m.test(prefix)
  if (!(builtin || desktop || devtools || playwright)) return text

  const words = query.split(/\s+/u).filter(Boolean)
  const header: string[] = []
  const body: string[] = []
  const pageChars = 16_384
  const parents: { indent: number; text: string }[] = []
  let previousGroup = ''
  let matches = 0
  let candidates = 0
  let shown = 0
  let used = 0
  let full = false
  let seenRefs = false

  // Walk the original string once. Keep only the current ancestors and the requested rows.
  for (let start = 0; start < text.length;) {
    const end = text.indexOf('\n', start)
    const stop = end < 0 ? text.length : end
    if (stop - start > 8192) return text // An opaque payload or very long value cannot safely be split into targets.
    const source = text.slice(start, stop).trimEnd()
    start = end < 0 ? text.length : end + 1
    const line = source.trimStart()
    if (!line) continue
    if (metadata.test(line)) {
      if (header.length >= 8) return text
      header.push(line)
      continue
    }
    if (line.startsWith('#') || line.startsWith('```')) continue
    const indent = source.length - line.length
    const row = line.replace(/^-\s+/, '')
    while (parents.length && parents[parents.length - 1]!.indent >= indent) parents.pop()
    const ref = nativeRef.test(row)
    if (ref) seenRefs = true
    // Native UIA also reports visible text (for example a confirmation) without an action index.
    const readable = desktop && /^(?:Text|StaticText|Label|Status|StatusBar)\b/i.test(row)
    if (ref || (query && (readable || (playwright && line.startsWith('- '))))) {
      candidates++
      const needsGroup = query || (!full && matches >= offset && shown < limit)
      const context = needsGroup ? parents.map(parent => parent.text).join(' / ') : ''
      const haystack = query ? (context + ' ' + row).toLowerCase() : ''
      if (words.every(word => haystack.includes(word))) {
        if (!full && matches >= offset && shown < limit) {
          const group = context !== previousGroup ? context : ''
          const cost = row.length + group.length + 2
          if (used + cost > pageChars) {
            if (!shown) return text // Preserve a long identity and its complete target.
            full = true
          } else {
            if (group) body.push(group)
            previousGroup = context
            body.push(row)
            used += cost
            shown++
          }
        }
        matches++
      }
    }
    if (landmark.test(row) && parents.length < 12) parents.push({ indent, text: row })
  }
  if (!seenRefs) return text
  const next = offset + shown
  const status = `ningbaiuse: ${shown}/${matches} matching rows${next < matches ? `; next offset=${next}` : ''}`
  const view = [...header, status, ...body].join('\n')
  return !offset && shown === candidates && view.length >= text.length ? text : view
}
