import { intentMatcher } from './ningbaiuse-intent.ts'
import type { FieldRequest } from './ningbaiuse-form.ts'
import { skipUnmatchedFlatRows } from './ningbaiuse-flat-rows.ts'
import { plannedControls } from './ningbaiuse-planned-controls.ts'

/** A view of an already rendered, authorized native observation. References belong to the driver. */
export interface ObservationOptions {
  query?: string
  offset?: number
  limit?: number
}
export const MAX_OBSERVATION_ROWS = 40
export const NO_SELECTION = 'Stop. ref=NONE index=-1'

/** Detach a retained row or locator from its potentially much larger native snapshot. */
export function detachObservationText(value: string): string {
  return Buffer.from(value, 'utf16le').toString('utf16le')
}
export interface TargetView {
  state: 'ready' | 'none' | 'ambiguous'
  refs: string[]
  selectors: string[]
  field?: FieldRequest
  checked?: boolean
  plannedGoal?: string
  semantic?: SemanticControl
}

export interface SemanticControl { label: string; group: string }
type ControlScore = ((label: string, group: string) => number) & { field?: FieldRequest; requiredNumber?: string }

const nativeRef = /^(?:\[\d+\]\s|uid=[\w.-]+\s)|\[ref=[\w.-]+\]/
const landmark = /^(?:(?:uid=[\w.-]+|\[\d+\])\s+)?(?:Window|Group|dialog|alertdialog|navigation|form|region|tabpanel|menu|toolbar|main|heading)\b/i
const metadata = /^(?:URL:|Title:|- Page (?:URL|Title):|uid=[\w.-]+ RootWebArea\b|window_id=|snapshot_id=|\(.*truncated\))/
const safetyNotice = /^[ \t]*(?:CHALLENGE:|### (?:Error|Modal state|Open tabs)|(?:- )?(?:alert|alertdialog)(?:\s|:|$))/im
export const hasNativeNotice = (text: string): boolean => safetyNotice.test(text)

type Format = 'browser' | 'windows' | 'devtools' | 'playwright'

// Searchable text and actionable output have different contracts. Keep the original row for output.
const numberedRef = /^\[\d+\]\s+/
const devtoolsRef = /^uid=[\w.-]+\s+/
// Playwright serializes role, quoted name, annotations and optional inline text in this order.
const playwrightRow = /^([\w-]+(?: "(?:\\.|[^"\\])*")?)((?: \[[^\]]+\])*)(:.*)?$/u
const playwrightRef = /\[ref=([\w.-]+)\]/
function playwrightId(row: string): string | undefined {
  return playwrightRef.exec(playwrightRow.exec(row)?.[2] ?? '')?.[1]
}
function playwrightKey(row: string): string | undefined {
  if (!row.startsWith("'")) return row
  // Only a single-quoted YAML key is decoded. The original serialized row remains the output.
  const parts = /^'((?:[^']|'')*)'(:.*)?$/u.exec(row)
  return parts ? parts[1]!.replace(/''/g, "'") + (parts[2] ?? '') : undefined
}
const browserSuffix = /(?: \{([^{}]*)\})?(?: \(iframe\))?(?: \(-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?\))?$/
function visibleText(row: string, format: Format): string {
  switch (format) {
    case 'browser': {
      const text = row.replace(numberedRef, '').replace(browserSuffix, '')
      // The accessibility renderer places coordinates and states after its quoted name.
      return /^(\S+ ".*?")(?= value="| \(-?\d| states=\[|$)/u.exec(text)?.[1] ?? text
    }
    case 'windows': return row.replace(numberedRef, '').replace(/ \[(?:id=|value=|actions=).*\]$/, '')
    case 'devtools': {
      const text = row.replace(devtoolsRef, '')
      return /^([\w-]+(?: "(?:\\.|[^"\\])*")?)(?:\s|$)/u.exec(text)?.[1] ?? text
    }
    case 'playwright': {
      const parts = playwrightRow.exec(row)
      return parts ? parts[1] + (parts[3] ?? '') : row
    }
  }
}

function reference(row: string, format: Exclude<Format, 'playwright'>): string | undefined {
  if (format === 'devtools') return /^uid=([\w.-]+)\s/u.exec(row)?.[1]
  return /^\[(\d+)\]\s/u.exec(row)?.[1]
}
const actionable = /^(?:button|pushbutton|splitbutton|hyperlink|link|input|edit|textbox|searchbox|combobox|checkbox|radio(?:button)?|option|listitem|tab(?:item)?|menuitem(?:checkbox|radio)?|slider|switch|spinbutton|treeitem|cell|select|textarea|a)(?:\b|:)/iu

function termMatcher(term: string): (text: string) => boolean {
  const startsWithNumber = /^\p{Nd}/u.test(term)
  const endsWithNumber = /\p{Nd}$/u.test(term)
  if (!startsWithNumber && !endsWithNumber) return text => text.includes(term)
  const literal = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp((startsWithNumber ? '(?<!\\p{Nd})' : '') + literal + (endsWithNumber ? '(?!\\p{Nd})' : ''), 'u')
  return text => pattern.test(text)
}

function rowMatcher(query: string, format: Format): (row: string, group: string) => boolean {
  if (/^\[\d+\]$/.test(query)) return row => row.startsWith(query + ' ')
  if (format === 'devtools' && /^uid=[\w.-]+$/.test(query)) {
    return row => row.toLowerCase().startsWith(query + ' ')
  }
  if (format === 'playwright' && /^(?:ref=[\w.-]+|\[ref=[\w.-]+\])$/.test(query)) {
    const expected = query.replace(/^\[?ref=|\]$/g, '')
    return row => playwrightId(row)?.toLowerCase() === expected
  }
  if (format === 'windows' && /^id=[^\s\[\]]+$/u.test(query)) {
    return row => / \[(id=[^\s\]]+)/i.exec(row)?.[1]?.toLowerCase() === query
  }
  const words = query.split(/\s+/u).map(termMatcher)
  // CSS syntax explicitly opts in to searching the browser renderer's selector field.
  if (format === 'browser' && /(?:^[#.{]|\[[^\]]+\]|\s[>+~]\s|:[\w-]+\()/u.test(query)) {
    const selector = query.replace(/^\{(.*)\}$/u, '$1')
    const matchSelector = termMatcher(selector)
    return row => (selector.length > 0 && matchSelector((browserSuffix.exec(row)?.[1] ?? '').toLowerCase())) ||
      words.every(match => match(visibleText(row, format).toLowerCase()))
  }
  return (row, group) => {
    const text = group + ' ' + visibleText(row, format).toLowerCase()
    return words.every(match => match(text))
  }
}

/** Match only explicit native formats. Unknown output, notices and image blocks remain with their provider. */
export function projectObservation(text: string, options: ObservationOptions = {},
  selection?: (view: TargetView) => void, goal?: string, captureSemantic = false): string {
  return renderObservation(text, options, selection, goal, undefined, captureSemantic ? {} : undefined)
}

export function projectPlannedObservation(text: string, options: ObservationOptions | undefined,
  selection: (view: TargetView) => void, goal: string): string {
  return renderObservation(text, options ?? {}, selection, undefined, plannedControls(goal))
}

export function findSemanticControl(text: string, matches: (control: SemanticControl) => boolean, field?: FieldRequest): TargetView | undefined {
  let view: TargetView | undefined
  const score = Object.assign((label: string, group: string) => matches({ label, group }) ? 1 : 0, { field })
  renderObservation(text, {}, result => { view = result }, undefined, undefined, { score })
  return view?.state === 'ready' ? view : undefined
}

function renderObservation(text: string, options: ObservationOptions, selection?: (view: TargetView) => void,
  goal?: string, plan?: ReturnType<typeof plannedControls>, semantic?: { score?: ControlScore }): string {
  const query = options.query?.trim().toLowerCase() ?? ''
  const offset = Math.max(0, Math.trunc(options.offset ?? 0))
  const limit = Math.max(1, Math.min(MAX_OBSERVATION_ROWS, Math.trunc(options.limit ?? 12)))
  if ((!semantic && !plan && !goal && !query && !offset && options.limit === undefined && text.length <= 1200) || hasNativeNotice(text)) return text

  const prefix = text.slice(0, 2048)
  const builtin = /^URL: /m.test(prefix)
  const desktop = /^window_id=\S+ pid=\S+ elements=\d+/m.test(prefix)
  const devtools = /^(?:uid=\S+ RootWebArea|\s*uid=\S+ (?:button|link|textbox))\b/im.test(prefix)
  const playwright = /(?:^### Snapshot\b|^\s*- [^\n]{1,240}\[ref=[\w.-]+\])/m.test(prefix)
  if (!(builtin || desktop || devtools || playwright)) return text

  const format = builtin ? 'browser' : desktop ? 'windows' : devtools ? 'devtools' : 'playwright'
  const matchRow = query ? rowMatcher(query, format) : undefined
  const score = semantic?.score ?? (goal ? intentMatcher(goal) : undefined)
  const skipFlat = builtin && !plan ? skipUnmatchedFlatRows(text, score ? '' : query, score?.requiredNumber) : undefined
  const proposed = plan ? [] as { line: number; key?: string; locator?: string; label: string; ref: string; selector?: string }[] : undefined
  const refs: string[] = [], selectors: string[] = []
  let best = 0, tied = false, bestRow = '', bestGroup = '', matchesFilter = true
  let bestControl: SemanticControl | undefined
  const header: string[] = []
  const body: string[] = []
  const pageChars = 16_384
  const parents: { indent: number; text: string; searchable: string; semanticName?: string }[] = []
  let groupContext: string | undefined
  let semanticGroup: string | undefined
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
    if (skipFlat && !parents.length && skipFlat(start, stop)) {
      candidates++
      seenRefs = true
      start = end < 0 ? text.length : end + 1
      continue
    }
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
    const key = format === 'playwright' ? playwrightKey(row) : row
    if (key === undefined) return text
    while (parents.length && parents[parents.length - 1]!.indent >= indent) {
      parents.pop()
      groupContext = undefined
      semanticGroup = undefined
    }
    const parts = format === 'playwright' ? playwrightRow.exec(key) : null
    const playwrightRefId = parts ? playwrightRef.exec(parts[2]!)?.[1] : undefined
    const ref = format === 'playwright' ? !!playwrightRefId : nativeRef.test(row)
    if (ref) seenRefs = true
    // Native UIA also reports visible text (for example a confirmation) without an action index.
    const readable = desktop && /^(?:Text|StaticText|Label|Status|StatusBar)\b/i.test(row)
    const plannedLabel = plan && ref ? (parts ? parts[1]! + (parts[3] ?? '') : visibleText(key, format)) : undefined
    const plannedActionable = plannedLabel !== undefined && actionable.test(plannedLabel)
    const nativeLocator = plannedActionable
      ? (builtin ? browserSuffix.exec(row)?.[1] : format === 'playwright' ? playwrightRefId : reference(key, format)) : undefined
    const plannedLocator = nativeLocator ? plan!.locator(nativeLocator) : undefined
    const plannedKey = plannedActionable && !/ \[(?:disabled|readonly)\](?: |:|$)|states=\[[^\]]*\bdisabled\b/iu.test(key)
      ? plan!.note(plannedLabel, parents.at(-1)?.searchable ?? '') : undefined
    if (score && ref) {
      const label = parts ? parts[1]! + (parts[3] ?? '') : visibleText(key, format)
      // Playwright appends current input contents after an already named control.
      const semanticLabel = semantic && parts?.[1]?.includes(' "') ? parts[1] : label
      const disabled = semantic ? / \[(?:disabled|readonly)(?:=true)?\](?: |:|$)/u.test(key)
        : score.field && / \[(?:disabled|readonly)\](?: |:|$)/u.test(key)
      const group = semantic ? semanticGroup ??= JSON.stringify(parents.map(parent => parent.semanticName)) : undefined
      const scoringLabel = semantic?.score ? semanticLabel : label
      const scoringGroup = semantic?.score ? group! : parents.at(-1)?.searchable ?? ''
      const weight = !disabled && actionable.test(label) ? score(scoringLabel, scoringGroup) : 0
      if (weight > best) {
        best = weight
        tied = false
        bestRow = row
        bestGroup = parents.at(-1)?.text ?? ''
        if (semantic) bestControl = { label: detachObservationText(semanticLabel), group: group! }
        // A model's follow-up query can narrow a confirmed match. Rank the
        // whole native view first so the filter cannot turn a tie into authority.
        matchesFilter = !matchRow || matchRow(key, parents.at(-1)?.searchable ?? '')
        refs.length = 0
        selectors.length = 0
        const id = format === 'playwright' ? playwrightRefId : reference(key, format)
        if (id !== undefined) refs.push(id)
        const selector = format === 'browser' && browserSuffix.exec(row)?.[1]
        if (selector) selectors.push(selector)
      } else if (weight && weight === best) tied = true
    } else if (!score && (ref || ((query || plan) && (readable || (playwright && line.startsWith('- ') && !row.startsWith('/')))))) {
      candidates++
      if (!matchRow || matchRow(key, parents.at(-1)?.searchable ?? '')) {
        if (!full && matches >= offset && shown < limit) {
          const context = groupContext ??= parents.length ? parents.map(parent => plan ? visibleText(
            format === 'playwright' ? playwrightKey(parent.text) ?? parent.text : parent.text, format) : parent.text).join(' / ') : ''
          const group = context !== previousGroup ? context : ''
          const cost = row.length + group.length + 2
          if (used + cost > pageChars) {
            if (!shown) return text // Preserve a long identity and its complete target.
            full = true
          } else {
            if (group) body.push(group)
            previousGroup = context
            body.push(row)
            if (selection && ref) {
              const id = format === 'playwright' ? playwrightRefId : reference(key, format)
              const selector = format === 'browser' && browserSuffix.exec(row)?.[1]
              if (proposed && id !== undefined) {
                proposed.push({ line: body.length - 1, key: plannedKey, locator: plannedLocator, label: plannedLabel!, ref: id, selector: selector || undefined })
              } else {
                if (id !== undefined) refs.push(id)
                if (selector) selectors.push(selector)
              }
            }
            used += cost
            shown++
          }
        }
        matches++
      }
    }
    if ((landmark.test(key) || (plan && desktop && /^(?:\[\d+\] )?(?:TitleBar|MenuBar)\b/iu.test(key))) && parents.length < 12) {
      const searchable = matchRow || score || plan ? (parents.at(-1)?.searchable ?? '') + ' ' + visibleText(key, format).toLowerCase() : ''
      parents.push({ indent, text: row, searchable, semanticName: semantic ? visibleText(key, format) : undefined })
      groupContext = undefined
      semanticGroup = undefined
    }
  }
  if (!seenRefs && !(score && /\(no (?:interactive elements|accessible interactive nodes)\)|^window_id=\S+ pid=\S+ elements=0\b/m.test(text))) return text
  if (score) {
    if (!best || tied || !refs.length || !matchesFilter || offset > 0) {
      selection?.({ state: tied ? 'ambiguous' : 'none', refs: [], selectors: [] })
      if (format === 'browser' || format === 'windows') {
        return (tied ? 'Multiple matching controls. Stop and ask for the group.' : '0/0 matching rows. Stop.')
          + '\nRow number: -1'
      }
      return tied ? 'Ambiguous controls. ' + NO_SELECTION + '. Ask for the group or label.'
        : 'No matching control. ' + NO_SELECTION
    }
    const checkable = score.field?.kind === 'checkbox' || score.field?.kind === 'radio'
    const checked = checkable && format === 'playwright' && !bestRow.includes('[checked=mixed]')
      ? /\[checked(?:=true)?\]/u.test(playwrightRow.exec(playwrightKey(bestRow) ?? '')?.[2] ?? '') : undefined
    selection?.({ state: 'ready', refs, selectors, ...(score.field ? { field: score.field, checked } : {}), ...(bestControl ? { semantic: bestControl } : {}) })
    // Windows actions require the published snapshot identity. Keep it alongside the native row.
    const identity = desktop ? header.filter(line => /^(window_id|snapshot_id)=/.test(line)) : []
    // A join of just one substring returns the same sliced string in V8.
    const focused = !identity.length && !bestGroup ? detachObservationText(bestRow)
      : [...identity, ...(bestGroup ? [bestGroup] : []), bestRow].join('\n')
    // On a small native toolbar the CSS locator can contain several other numbers.
    // Keep it verbatim for dispatch and identify the row the driver actually returned.
    if (format === 'browser' && text.length <= 1200 && /\d/u.test(bestRow.replace(numberedRef, ''))) {
      const numbered = focused + '\nRow number: ' + refs[0]
      if (numbered.length <= text.length) return numbered
    }
    return focused.length <= text.length ? focused : text
  }
  if (plan && proposed) {
    const incomplete = header.some(line => /\btruncated\b/iu.test(line))
    for (const row of proposed) {
      if (!plan.unique(row.key, incomplete) || !plan.unique(row.locator)) {
        body[row.line] = actionable.test(row.label) ? row.label + ' (observe only)' : row.label
        continue
      }
      refs.push(row.ref)
      if (row.selector) selectors.push(row.selector)
    }
  }
  if (selection) selection({ state: refs.length ? 'ready' : 'none', refs, selectors, ...(plan ? { plannedGoal: plan.goal } : {}) })
  const next = offset + shown
  const status = `ningbaiuse: ${shown}/${matches} matching rows${next < matches ? `; next offset=${next}` : ''}`
  if (!matches && query) body.push('No matching target. Try a shorter visible label or refresh the observation.')
  const view = [...header, status, ...body].join('\n')
  return !plan && !offset && shown === candidates && view.length >= text.length ? text : view
}
