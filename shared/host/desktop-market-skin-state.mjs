// @ts-check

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
    } else if (opening) {
      sections.push({ ...opening, end: text[end] === '\n' ? end + 1 : end, bodyEnd: match.index })
      opening = undefined
    }
  }
  closeIncomplete()
  return sections
}

/** @param {string} line */
export function readMarketSkinRowId(line) {
  const id = /^-[ \t]+id:[ \t]*(["']?)([A-Za-z0-9._/@-]+)\1(?:[ \t]+#.*)?[ \t]*$/u.exec(line)?.[2]
  return id !== undefined && isMarketSkinId(id) ? id : undefined
}

/** Read plain top-level disabled overrides from one managed market payload. @param {string} source */
export function readMarketSkinRows(source) {
  /** @type {Map<string, boolean>} */
  const rows = new Map()
  /** @type {string | undefined} */
  let id
  /** @type {boolean | undefined} */
  let disabled
  let fieldIndent = Infinity
  let named = false
  const commit = () => {
    if (id !== undefined && !named && disabled !== undefined) rows.set(id, disabled)
  }
  for (const line of source.split(/\r?\n/u)) {
    const content = line.trim()
    if (!content || content.startsWith('#')) continue
    const indent = /^[ \t]*/u.exec(line)?.[0].length ?? 0
    if (indent === 0) {
      commit()
      id = readMarketSkinRowId(line)
      fieldIndent = Infinity
      disabled = undefined
      named = false
    } else if (id !== undefined && indent <= fieldIndent) {
      if (indent < fieldIndent) {
        fieldIndent = indent
        disabled = undefined
        named = false
      }
      const field = /^(["']?)([A-Za-z][\w-]*)\1[ \t]*:[ \t]*(.*)$/u.exec(content)
      if (!field) continue
      if (field[2] === 'name') named = true
      if (field[2] === 'disabled' && disabled === undefined) {
        const value = /^(true|false)(?:[ \t]+#.*)?[ \t]*$/u.exec(field[3])?.[1]
        if (value !== undefined) disabled = value === 'true'
      }
    }
  }
  commit()
  return rows
}

/** @param {string} text @param {{recoverIncomplete?: boolean}} [options] */
export function readMarketSkinState(text, { recoverIncomplete = false } = {}) {
  return committedRows(text, managedSections(text, recoverIncomplete))
}

/** @param {string} text @param {ReturnType<typeof managedSections>} sections */
function committedRows(text, sections) {
  return new Map(sections.flatMap(section => section.bodyEnd === undefined
    ? [] : [...readMarketSkinRows(text.slice(section.bodyStart, section.bodyEnd))]))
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

/** @param {string} text @param {ReadonlyMap<string, boolean>} rows @param {{recoverIncomplete?: boolean, preserveUnchanged?: boolean}} [options] */
export function replaceMarketSkinState(text, rows, { recoverIncomplete = false, preserveUnchanged = false } = {}) {
  const sections = managedSections(text, recoverIncomplete)
  const content = renderRows(rows)
  // A startup refresh must leave an unchanged committed section at its
  // original priority. Explicit updates and incomplete sections still rebuild.
  if (preserveUnchanged && sections.length === 1 && sections[0].bodyEnd !== undefined
    && renderRows(committedRows(text, sections)) === content) return text
  // An incomplete comment marker does not own the remaining YAML. Recover
  // the opening line only, leaving all subsequent profile rows in place.
  let outside = ''
  let offset = 0
  for (const section of sections) {
    outside += text.slice(offset, section.start)
    offset = section.end
  }
  outside += text.slice(offset)
  if (!content) return outside
  const retained = outside.replace(/^\[\][ \t]*(?:\r?\n|$)/gmu, '')
  const state = `${MARKET_SKIN_STATE_START}\n${content}\n${MARKET_SKIN_STATE_END}\n`
  const separator = retained && !retained.endsWith('\n') ? '\n' : ''
  return `${retained}${separator}${state}`
}

/** @param {string} text @param {Iterable<string>} ids */
export function appendDisabledMarketSkinRows(text, ids) {
  const sections = managedSections(text, false)
  const current = committedRows(text, sections)
  const additions = new Map([...new Set(ids)].filter(id => isMarketSkinId(id) && !current.has(id)).map(id => [id, true]))
  if (additions.size === 0) return text
  const closing = sections.length === 1 ? sections[0].bodyEnd : undefined
  if (closing === undefined) return replaceMarketSkinState(text, new Map([...current, ...additions]))
  return `${text.slice(0, closing)}${renderRows(additions)}\n${text.slice(closing)}`
}
