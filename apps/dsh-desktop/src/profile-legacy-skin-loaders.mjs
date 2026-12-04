import { isMap, isSeq, parseDocument, visit } from 'yaml'

const LEGACY_SKIN_PACKAGE_PREFIXES = [
  '@deepseek-ai/dsh-client-ui-skin-',
  '@linxin666/dsh-client-ui-skin-',
]

function legacyPackagePrefix(name) {
  if (typeof name !== 'string') return undefined
  return LEGACY_SKIN_PACKAGE_PREFIXES.find(prefix => name.startsWith(prefix) && name !== prefix + 'center')
}

export function isRetiredLegacySkinPackage(name) {
  return legacyPackagePrefix(name) !== undefined
}

function legacyPackageSkinId(name) {
  const prefix = legacyPackagePrefix(name)
  if (!prefix) return undefined
  const id = name.slice(prefix.length)
  return /^[a-z0-9-]+$/u.test(id) ? id : undefined
}

function legacyLoaderSkinId(id) {
  const skin = typeof id === 'string' ? /^ui-skin-([a-z0-9-]+)$/u.exec(id)?.[1] : undefined
  return skin !== 'center' ? skin : undefined
}

function patchEntries(source) {
  const entries = []
  if (!source?.includes('ui-skin-')) return entries
  const document = parseDocument(source, { keepSourceTokens: true })
  if (document.errors.length || !isSeq(document.contents)) return entries

  function collect(sequence, parent) {
    for (const [index, row] of sequence.items.entries()) {
      if (!isMap(row)) continue
      const entry = { row, sequence, index, parent }
      entries.push(entry)
      if (!parent) {
        const insert = row.get('insert', true)
        if (isSeq(insert)) collect(insert, { entry, field: 'insert' })
      }
      if (row.get('name') === 'cordis:group' && row.get('group') === true) {
        const children = row.get('config', true)
        if (isSeq(children)) collect(children, { entry, field: 'config' })
      }
    }
  }
  collect(document.contents)
  return entries
}

export function legacySkinSelection(source) {
  const rows = patchEntries(source)
  for (const { row } of rows.toReversed()) {
    const packageName = row.get('name')
    const skinId = legacyPackageSkinId(packageName)
    if (skinId) return { packageName, skinId }
  }
  const enabledIds = new Set()
  for (const { row } of rows) {
    const id = legacyLoaderSkinId(row.get('id'))
    if (id && row.get('disabled') !== true) enabledIds.add(id)
  }
  if (enabledIds.size !== 1) return undefined
  const [skinId] = enabledIds
  return { packageName: LEGACY_SKIN_PACKAGE_PREFIXES[1] + skinId, skinId }
}

function sequenceItemToken(entry, type) {
  return entry.sequence.srcToken.items[entry.index]?.start.find(token => token.type === type)
}

function blockEntryRange(source, entry) {
  const { offset } = sequenceItemToken(entry, 'seq-item-ind')
  const lineStart = source.lastIndexOf('\n', offset - 1) + 1
  const start = lineStart === 0 && source[0] === '\uFEFF' ? 1 : lineStart
  return { start, end: entry.row.range[1], text: '' }
}

function emptyBlockValue(source, entries) {
  const { entry: owner, field } = entries[0].parent
  const key = owner.row.items.find(pair => pair.key.value === field).key
  const keyIndent = key.range[0] - source.lastIndexOf('\n', key.range[0] - 1) - 1
  const edits = entries.map(entry => blockEntryRange(source, entry))
  const first = edits[0]
  const newline = source.slice(first.end - 2, first.end) === '\r\n' ? '\r\n' : '\n'
  first.text = ' '.repeat(keyIndent + 2) + '[]' + newline
  return edits
}

function flowEdits(entries) {
  const { sequence } = entries[0]
  const removed = new Set(entries.map(entry => entry.index))
  const firstRetained = sequence.items.findIndex((_, index) => !removed.has(index))
  const edits = entries.map(entry => {
    const prefix = sequence.srcToken.items[entry.index].start.find(token => token.type === 'anchor' || token.type === 'tag')
    return { start: prefix?.offset ?? entry.row.range[0], end: entry.row.range[1], text: '' }
  })
  // Commas precede their node in YAML's token stream. Keep those separating
  // surviving nodes and, for nonempty sequences, the optional trailing comma.
  for (const [index, item] of sequence.srcToken.items.entries()) {
    if (!removed.has(index) && index !== firstRetained && firstRetained !== -1) continue
    const comma = item.start.find(token => token.type === 'comma')
    if (comma) edits.push({ start: comma.offset, end: comma.offset + 1, text: '' })
  }
  return edits
}

function hasSurvivingAnchorReferences(source, edits) {
  if (!source.includes('&') || !source.includes('*')) return false
  const document = parseDocument(source)
  const removed = node => node && edits.some(({ start, end }) => start <= node.range[0] && node.range[0] < end)
  let referenced = false
  visit(document, {
    Alias(_key, alias) {
      if (!removed(alias) && removed(alias.resolve(document))) {
        referenced = true
        return visit.BREAK
      }
    },
  })
  return referenced
}

export function stripLegacySkinLoaderRows(source) {
  const entries = patchEntries(source)
  const bySequence = new Map()
  const retired = new Set()
  for (const entry of entries) {
    const { row, sequence } = entry
    if (!bySequence.has(sequence)) bySequence.set(sequence, [])
    bySequence.get(sequence).push(entry)
    if (legacyPackageSkinId(row.get('name')) || legacyLoaderSkinId(row.get('id'))) retired.add(entry)
  }
  if (!retired.size) return source

  // An insertion wrapper owns no other settings when insert is its only
  // field. Remove it once all its loaders are retired.
  for (const [sequence, siblings] of bySequence) {
    const parent = siblings[0].parent
    if (parent?.field === 'insert' && parent.entry.row.items.length === 1
      && siblings.length === sequence.items.length && siblings.every(entry => retired.has(entry))) {
      retired.add(parent.entry)
    }
  }
  const edits = []
  for (const [sequence, siblings] of bySequence) {
    const parent = siblings[0].parent
    let ancestor = parent
    while (ancestor && !retired.has(ancestor.entry)) ancestor = ancestor.entry.parent
    if (ancestor) continue
    const removed = siblings.filter(entry => retired.has(entry))
    if (!removed.length) continue
    if (sequence.flow) edits.push(...flowEdits(removed))
    else if (parent && removed.length === sequence.items.length) edits.push(...emptyBlockValue(source, removed))
    else edits.push(...removed.map(entry => blockEntryRange(source, entry)))
  }

  if (hasSurvivingAnchorReferences(source, edits)) return source
  let result = source
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, start) + text + result.slice(end)
  }
  // A retained row can refer to an anchor declared in a retired loader.
  // Keep its source intact when surgery would leave a broken document.
  const document = parseDocument(result)
  if (document.errors.length) return source
  try { document.toJS() } catch { return source }
  return result
}
