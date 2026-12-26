import { isDeepStrictEqual } from 'node:util'
import { isMap, isSeq, parseDocument, visit } from 'yaml'

function markerOffsets(source, marker) {
  const offsets = []
  for (let index = source.indexOf(marker); index !== -1; index = source.indexOf(marker, index + marker.length)) {
    const atLineStart = index === 0 || source[index - 1] === '\n' || (index === 1 && source[0] === '\uFEFF')
    if (!atLineStart) continue
    const lineEnd = source.indexOf('\n', index)
    const remainder = source.slice(index + marker.length, lineEnd === -1 ? source.length : lineEnd)
    if (/^[ \t]*\r?$/u.test(remainder)) offsets.push(index)
  }
  return offsets
}

/** Recognize only complete top-level marker comments. Nested YAML values are user data. */
export function managedPatchBounds(input, startMarker, endMarker, { recoverLegacy = false } = {}) {
  if (!startMarker || !endMarker || startMarker === endMarker) throw new TypeError('distinct managed patch markers are required')
  const source = String(input)
  const starts = markerOffsets(source, startMarker)
  const ends = markerOffsets(source, endMarker)
  const [start] = starts
  if (recoverLegacy) {
    if (start === undefined) return undefined
    const end = ends.find(offset => offset > start)
    if (end === undefined) return { start, end: source.length, complete: false }
    const nextLine = source.indexOf('\n', end + endMarker.length)
    return { start, end: end + endMarker.length, after: nextLine === -1 ? source.length : nextLine + 1, complete: true }
  }
  const [bodyEnd] = ends
  if (start === undefined && bodyEnd === undefined) return undefined
  if (starts.length > 1 || ends.length > 1 || start === undefined || bodyEnd < start) {
    throw new Error('managed patch section boundaries are ambiguous')
  }
  if (bodyEnd === undefined) throw new Error('managed patch section is unterminated')
  const end = bodyEnd + endMarker.length
  const newline = source.indexOf('\n', end)
  return { start, bodyStart: start + startMarker.length, bodyEnd, end, after: newline === -1 ? source.length : newline + 1, complete: true }
}

/** Join YAML fragments without trimming blank lines that can belong to block scalars. */
export function joinPatchFragments(...fragments) {
  let result = ''
  for (const fragment of fragments) {
    if (fragment.length === 0) continue
    if (result.length > 0 && !result.endsWith('\n') && !/^\r?\n/u.test(fragment)) result += '\n'
    result += fragment
  }
  return result
}

export function renderManagedPatch(document, startMarker, endMarker) {
  return joinPatchFragments(`${startMarker}\n`, String(document), `${endMarker}\n`)
}

/** Inspect original alias targets before replacing or moving source ranges. */
export function somePatchAliasBinding(source, matches) {
  if (!source.includes('&') || !source.includes('*')) return false
  const document = parseDocument(source)
  let found = false
  visit(document, {
    Alias(_key, alias) {
      const target = alias.resolve(document)
      if (target && matches(alias.range[0], target.range[0], target.range[1])) {
        found = true
        return visit.BREAK
      }
    },
  })
  return found
}

export function parseManagedPatch(source) {
  const document = parseDocument(source)
  if (document.errors.length || (document.contents !== null && !isSeq(document.contents))) {
    throw new Error('managed patch must be a valid YAML sequence')
  }
  document.toJS()
  return document
}

// A standalone JSON/YAML array cannot be concatenated with the managed
// block sequence. Change only its outer list style, keeping row order,
// quoted scalars, comments, tags and anchor references in the YAML document.
function appendablePatchRows(source) {
  if (!source.includes('[')) return source
  const document = parseDocument(source)
  if (!isSeq(document.contents) || !document.contents.flow) return source
  if (document.errors.length) throw new Error('invalid flow-style profile patch')
  const original = document.toJS()
  document.contents.flow = false
  document.directives.docStart = false
  document.directives.docEnd = false
  const rendered = document.toString({ lineWidth: 0 })
  if (!isDeepStrictEqual(parseManagedPatch(rendered).toJS(), original)) {
    throw new Error('profile patch sequence conversion would change user data')
  }
  return original.length ? rendered : rendered.replace(/^\[\]/mu, '')
}

export function reconcileManagedPatch(existing, template, startMarker, endMarker) {
  const source = String(existing)
  const bounds = managedPatchBounds(source, startMarker, endMarker)
  if (bounds === undefined) return { managed: template, remainder: appendablePatchRows(source) }
  parseManagedPatch(source)
  const previous = parseManagedPatch(source.slice(bounds.bodyStart, bounds.bodyEnd))
  const templateBounds = managedPatchBounds(template, startMarker, endMarker)
  const defaults = parseManagedPatch(template.slice(templateBounds.bodyStart, templateBounds.bodyEnd))
  const original = String(defaults)
  const preserved = parseDocument('[]')
  preserved.contents.flow = false
  const claimed = new Set()
  if (typeof previous.commentBefore === 'string') defaults.commentBefore = previous.commentBefore
  if (typeof previous.comment === 'string') defaults.comment = previous.comment
  for (const row of previous.contents?.items ?? []) {
    if (!isMap(row)) throw new Error('managed patch row must be a YAML mapping')
    const id = row.get('id')
    const insertion = row.get('insert', true)
    let target = typeof id === 'string'
      ? defaults.contents.items.findIndex(candidate => candidate.get('id') === id)
      : -1
    if (insertion !== undefined) {
      if (!isSeq(insertion)) throw new Error('managed patch insert must be a YAML sequence')
      const matches = defaults.contents.items.flatMap((candidate, index) => {
        const children = candidate.get('insert', true)
        return isSeq(children) && children.items.some(child => insertion.items.some(actual =>
          isMap(actual) && actual.get('id') === child.get('id'))) ? [index] : []
      })
      if (matches.length > 1) throw new Error('managed patch insert ownership is ambiguous')
      target = matches[0] ?? -1
    }
    if (target === -1) {
      preserved.contents.items.push(row.clone())
      continue
    }
    if (claimed.has(target)) throw new Error('managed patch row ownership is ambiguous')
    claimed.add(target)
    const candidate = defaults.contents.items[target]
    const replacement = row.clone()
    if (isSeq(insertion)) {
      const expected = candidate.get('insert', true)
      const children = replacement.get('insert', true)
      const identities = new Set()
      for (const child of children.items) {
        if (!isMap(child) || typeof child.get('id') !== 'string' || identities.has(child.get('id'))) {
          throw new Error('managed patch insert identities are ambiguous')
        }
        identities.add(child.get('id'))
      }
      for (const child of expected.items) {
        if (!identities.has(child.get('id'))) children.items.push(child.clone())
      }
    }
    defaults.contents.items[target] = replacement
  }
  const rendered = String(defaults)
  const managed = rendered === original ? template : renderManagedPatch(rendered, startMarker, endMarker)
  // The SDK applies later overrides last. Keep displaced user rows in source order.
  const extra = preserved.contents.items.length ? String(preserved) : ''
  const prefix = source.slice(0, bounds.start).replace(/^\uFEFF/u, '')
  const remainder = joinPatchFragments(prefix, extra, source.slice(bounds.after))
  parseManagedPatch(joinPatchFragments(managed, remainder))
  return { managed, remainder }
}
