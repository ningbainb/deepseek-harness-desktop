// @ts-check

import { isMap, isScalar, isSeq, parseDocument } from 'yaml'

export const MARKET_SKIN_STATE_START = '# --- dsh-desktop skin state (auto-generated; do not edit) ---'
export const MARKET_SKIN_STATE_END = '# --- end dsh-desktop skin state ---'

/** @param {string} id */
export function isMarketSkinId(id) {
  return /^[A-Za-z0-9._/@-]+$/u.test(id) && !id.startsWith('ui-skin-')
}

const markers = [MARKET_SKIN_STATE_START, MARKET_SKIN_STATE_END].map(marker => marker.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
const markerPattern = new RegExp(`^(?:${markers.join('|')})[ \\t]*\\r?$`, 'gmu')

/** @param {string} text @param {boolean} recoverIncomplete */
function managedSections(text, recoverIncomplete) {
  /** @type {{ start: number; bodyStart: number; end: number; bodyEnd?: number }[]} */
  const sections = []
  /** @type {{ start: number; bodyStart: number } | undefined} */
  let opening
  const closeIncomplete = () => {
    if (!opening) return
    if (!recoverIncomplete) throw new Error('desktopSkinState: managed skin section is unterminated')
    sections.push({ ...opening, end: opening.bodyStart })
  }
  for (const match of text.matchAll(markerPattern)) {
    const end = match.index + match[0].length
    if (match[0].startsWith(MARKET_SKIN_STATE_START)) {
      closeIncomplete()
      opening = { start: match.index, bodyStart: text[end] === '\n' ? end + 1 : end }
    } else {
      const lineEnd = text[end] === '\n' ? end + 1 : end
      if (opening) {
        sections.push({ ...opening, end: lineEnd, bodyEnd: match.index })
        opening = undefined
      } else if (recoverIncomplete) {
        sections.push({ start: match.index, bodyStart: lineEnd, end: lineEnd })
      }
    }
  }
  closeIncomplete()
  return sections
}

/** @param {string} text @param {number} start @param {number} end */
export function overlapsMarketSkinSection(text, start, end) {
  return managedSections(text, true).some(section => section.start < end && start < section.end)
}

export const LEGACY_DESKTOP_SKIN_PACKAGE_PREFIX = '@linxin666/dsh-client-ui-skin-'
const LEGACY_SKIN_PREFIXES = ['@deepseek-ai/dsh-client-ui-skin-', LEGACY_DESKTOP_SKIN_PACKAGE_PREFIX]

/** @param {unknown} name */
export function legacySkinPackagePrefix(name) {
  if (typeof name !== 'string') return undefined
  return LEGACY_SKIN_PREFIXES.find(prefix => name.startsWith(prefix) && name !== prefix + 'center')
}

/** @param {unknown} id */
export function legacySkinLoaderId(id) {
  const skin = typeof id === 'string' ? /^ui-skin-([a-z0-9-]+)$/u.exec(id)?.[1] : undefined
  return skin !== 'center' ? skin : undefined
}

/** @param {unknown} node */
function scalarValue(node) {
  return isScalar(node) && !node.tag ? node.value : undefined
}

/** @param {unknown} node */
function plainScalar(node) {
  return isScalar(node) && !node.anchor ? scalarValue(node) : undefined
}

/** @param {unknown} row */
function retiredSkinInsert(row) {
  if (!isMap(row) || row.anchor || row.tag || row.items.length !== 1 || plainScalar(row.items[0].key) !== 'insert') return false
  const items = row.items[0].value
  if (!isSeq(items) || items.anchor || items.tag || items.items.length !== 1) return false
  const item = items.items[0]
  if (!isMap(item) || item.anchor || item.tag || item.items.length !== 2 || item.items.some(pair => typeof plainScalar(pair.key) !== 'string')) return false
  const name = plainScalar(item.get('name', true))
  const id = plainScalar(item.get('id', true))
  if (typeof name !== 'string' || typeof id !== 'string') return false
  const prefix = legacySkinPackagePrefix(name)
  return prefix !== undefined && legacySkinLoaderId(id) === name.slice(prefix.length)
}

/** @param {string} text */
function readPatch(text) {
  const { contents, errors } = parseDocument(text)
  if (errors.length || contents !== null && !isSeq(contents)) throw new Error('desktopSkinState: profile patch must be a valid YAML sequence')
  return contents
}

/** @param {string} suffix */
function needsScalarBoundary(suffix) {
  return /^(?:[ \t]*\r?\n|[ \t]+#)/u.test(suffix)
}

/** @param {string} text @param {number} start @param {number} end */
function ownedRowEdit(text, start, end) {
  if (text[end - 1] === '\n') {
    // Keep a top-level boundary before a blank line that a prior |+ value could absorb.
    const comment = needsScalarBoundary(text.slice(end)) ? (text[end - 2] === '\r' ? '#\r\n' : '#\n') : ''
    return { start, end, comment }
  }
  const nextLine = text.indexOf('\n', end)
  const lineEnd = nextLine === -1 ? text.length : nextLine
  const tail = text.slice(end, lineEnd).trim()
  if (tail && !tail.startsWith('#')) return undefined
  const newline = text[lineEnd - 1] === '\r' ? '\r\n' : '\n'
  return { start, end: nextLine === -1 ? lineEnd : lineEnd + 1, comment: (tail || '#') + newline }
}

/** @param {string} text @param {ReturnType<typeof managedSections>} sections */
function marketRows(text, sections) {
  const groups = new Map(sections.map(section => [section, {
    selections: /** @type {{ override: [string, boolean]; managed: boolean }[]} */ ([]),
    edits: /** @type {{ start: number; end: number; comment: string }[]} */ ([]),
  }]))
  if (groups.size === 0) return groups
  const sequence = readPatch(text)
  if (!sequence || sequence.flow) return groups
  let sectionIndex = 0
  for (const row of sequence.items) {
    if (!isMap(row) || !row.range) continue
    const start = text.lastIndexOf('\n', row.range[0] - 1) + 1
    while (sectionIndex < sections.length && sections[sectionIndex].end <= start) sectionIndex++
    const section = sections[sectionIndex]
    if (section?.bodyEnd === undefined || start < section.bodyStart || row.range[1] > section.bodyEnd) continue
    const group = groups.get(section)
    if (!group) continue

    const idNode = row.get('id', true)
    const disabledNode = row.get('disabled', true)
    const id = scalarValue(idNode)
    const disabled = scalarValue(disabledNode)
    const completeToggle = row.items.length === 2 && typeof plainScalar(idNode) === 'string'
      && typeof plainScalar(disabledNode) === 'boolean' && row.items.every(pair => typeof plainScalar(pair.key) === 'string')
    const recognized = completeToggle && typeof id === 'string' && (isMarketSkinId(id) || legacySkinLoaderId(id) !== undefined)
    const standalone = !row.anchor && !row.tag && /^-[ \t]*$/u.test(text.slice(start, row.range[0]))
    const edit = standalone && (recognized || retiredSkinInsert(row)) ? ownedRowEdit(text, start, row.range[1]) : undefined
    const managed = edit !== undefined && edit.end <= section.bodyEnd
    if (managed) group.edits.push(edit)

    // An authored row can carry a real selection even though the writer cannot replace it.
    if (typeof id === 'string' && isMarketSkinId(id) && typeof disabled === 'boolean' && !row.has('name')) {
      group.selections.push({ override: [id, disabled], managed })
    }
  }
  return groups
}

/** @param {string} text @param {{recoverIncomplete?: boolean, managedOnly?: boolean}} [options] */
export function readMarketSkinState(text, { recoverIncomplete = false, managedOnly = false } = {}) {
  const groups = marketRows(text, managedSections(text, recoverIncomplete))
  return new Map([...groups.values()].flatMap(({ selections }) =>
    selections.filter(selection => !managedOnly || selection.managed).map(selection => selection.override)))
}

/** @param {string} id */
function renderId(id) {
  return /^[A-Za-z_][A-Za-z0-9._/@-]*$/u.test(id) && !/^(?:true|false|null|yes|no|on|off|y|n)$/iu.test(id)
    ? id : JSON.stringify(id)
}

/** @param {ReadonlyMap<string, boolean>} rows */
function renderRows(rows) {
  return [...rows].filter(([id]) => isMarketSkinId(id))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([id, disabled]) => `- id: ${renderId(id)}\n  disabled: ${disabled ? 'true' : 'false'}`).join('\n')
}

/** @param {string} text */
function withoutEmptyRoot(text) {
  const root = readPatch(text)
  if (!root?.flow || root.items.length || !root.range || root.anchor || root.tag) return text
  return text.slice(0, root.range[0]) + text.slice(root.range[1])
}

/** @param {string} text @param {string} content */
function appendMarketSection(text, content) {
  if (!content) return text
  const retained = text
  const separator = retained && !retained.endsWith('\n') ? '\n' : ''
  return `${retained}${separator}${MARKET_SKIN_STATE_START}\n${content}\n${MARKET_SKIN_STATE_END}\n`
}

/** @param {string} text @param {ReturnType<typeof managedSections>} sections */
function removeSections(text, sections) {
  let retained = ''
  let offset = 0
  for (const section of sections) {
    retained += text.slice(offset, section.start)
    if (section.bodyEnd === undefined) {
      // Keep the comment boundary of any preceding YAML block scalar.
      retained += text.slice(section.start, section.end).endsWith('\r\n') ? '#\r\n' : '#\n'
    }
    offset = section.end
  }
  return retained + text.slice(offset)
}

/** @param {string} text @param {ReadonlyMap<string, boolean>} rows */
export function replaceMarketSkinState(text, rows) {
  const sections = managedSections(text, false)
  const groups = marketRows(text, sections)
  let retained = ''
  let offset = 0
  for (const [section, { edits }] of groups) {
    let body = ''
    let from = section.bodyStart
    for (const { start, end, comment } of edits) {
      body += text.slice(from, start) + comment
      from = end
    }
    body += text.slice(from, section.bodyEnd)
    retained += text.slice(offset, section.start)
    const newline = text.slice(section.bodyStart - 2, section.bodyStart) === '\r\n' ? '\r\n' : '\n'
    if (body.split('\n').some(line => line.trim() && !line.trimStart().startsWith('#'))) {
      retained += '#' + newline + body + '#' + newline
    } else if (section.start > 0 && needsScalarBoundary(text.slice(section.end))) {
      retained += '#' + newline
    }
    offset = section.end
  }
  retained += text.slice(offset)
  const content = renderRows(rows)
  const next = content ? appendMarketSection(withoutEmptyRoot(retained), content) : retained
  readPatch(next)
  return next
}

/** Add only migrated rows. Existing sections stay at their original YAML priority.
 * @param {string} text @param {ReadonlyMap<string, boolean>} migratedRows
 */
export function reconcileMarketSkinState(text, migratedRows) {
  const incomplete = managedSections(text, true).filter(section => section.bodyEnd === undefined)
  const retained = removeSections(text, incomplete)
  const content = renderRows(migratedRows)
  if (!content) return retained
  const next = appendMarketSection(withoutEmptyRoot(retained), content)
  readPatch(next)
  return next
}

/** @param {string} text @param {Iterable<string>} ids */
export function appendDisabledMarketSkinRows(text, ids) {
  const sections = managedSections(text, false)
  const current = new Set([...marketRows(text, sections).values()].flatMap(group => group.selections.map(row => row.override[0])))
  const additions = new Map([...new Set(ids)].filter(id => isMarketSkinId(id) && !current.has(id)).map(id => [id, true]))
  if (additions.size === 0) return text
  const source = withoutEmptyRoot(text)
  const closing = source === text ? sections.at(-1)?.bodyEnd : undefined
  const rows = renderRows(additions)
  const next = closing === undefined
    ? appendMarketSection(source, rows)
    : `${text.slice(0, closing)}${rows}\n${text.slice(closing)}`
  readPatch(next)
  return next
}
