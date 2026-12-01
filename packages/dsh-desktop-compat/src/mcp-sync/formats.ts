export const CLI_TARGETS = ['claude-code', 'codex', 'opencode'] as const
export type CliTarget = typeof CLI_TARGETS[number]
export type PortableServer = { name: string; url: string }
export type Insertion = { offset: number; text: string }

export class McpSyncError extends Error {
  constructor(readonly code: string) {
    super(code)
  }
}

export function isServerName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,47}$/u.test(value)
    && !['__proto__', 'constructor', 'prototype', 'servers'].includes(value)
}

function publicHttps(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 512) return
  // Use endpoint-shaped paths whose components cannot be credential payloads.
  if (!/^https:\/\/[a-z0-9.-]+(?::443)?(?:\/(?:api\/)?(?:v[0-9]{1,2}\/)?(?:mcp|sse|streamable-http)(?:\/(?:v[0-9]{1,2}|sse|streamable-http))?\/?|\/)?$/iu.test(value)) return
  if (!URL.canParse(value)) return
  const url = new URL(value)
  const labels = url.hostname.split('.')
  if (labels.length < 2 || !/^[a-z]{2,24}$/u.test(labels.at(-1) ?? '')
    || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,45}[a-z0-9])?$/u.test(label))
    || /(?:^|\.)(?:localhost|local|internal|intranet|test|invalid|onion)$/u.test(url.hostname)) return
  return url.href
}

interface Value {
  start: number
  end: number
  properties?: Map<string, Value>
  lastValueEnd?: number
}

function invalid(): never { throw new McpSyncError('unsupported-config') }

// Track object member names and value spans. Decode scalar strings only for
// the selected server's explicitly allowed fields.
function parseJson(text: string, comments: boolean): Value {
  let offset = text.charCodeAt(0) === 0xfeff ? 1 : 0
  const string = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y
  const scalar = /(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[Ee][+-]?[0-9]+)?)/y
  const whitespace = /[ \r\n\t]*/y
  function trivia(): void {
    while (true) {
      whitespace.lastIndex = offset
      whitespace.exec(text)
      offset = whitespace.lastIndex
      if (comments && text.startsWith('//', offset)) {
        const eol = text.indexOf('\n', offset + 2)
        offset = eol === -1 ? text.length : eol + 1
      } else if (comments && text.startsWith('/*', offset)) {
        const closing = text.indexOf('*/', offset + 2)
        if (closing === -1) invalid()
        offset = closing + 2
      } else return
    }
  }
  function readString(): string {
    string.lastIndex = offset
    const token = string.exec(text)?.[0]
    if (token === undefined) invalid()
    offset = string.lastIndex
    return token
  }
  function value(depth: number): Value {
    if (depth > 80) invalid()
    trivia()
    const start = offset
    const token = text[offset]
    if (token !== '{' && token !== '[') {
      if (token === '"') readString()
      else {
        scalar.lastIndex = offset
        if (!scalar.exec(text)) invalid()
        offset = scalar.lastIndex
      }
      return { start, end: offset }
    }
    offset++
    const closing = token === '{' ? '}' : ']'
    const properties = token === '{' ? new Map<string, Value>() : undefined
    let lastValueEnd: number | undefined
    trivia()
    while (text[offset] !== closing) {
      if (properties) {
        const name = JSON.parse(readString()) as string
        if (properties.has(name)) invalid()
        trivia()
        if (text[offset++] !== ':') invalid()
        const property = value(depth + 1)
        properties.set(name, property)
      } else value(depth + 1)
      lastValueEnd = offset
      trivia()
      if (text[offset] === closing) break
      if (text[offset++] !== ',') invalid()
      trivia()
      if (!comments && text[offset] === closing) invalid()
    }
    return { start, end: ++offset, properties, lastValueEnd }
  }
  const root = value(0)
  trivia()
  if (!root.properties || offset !== text.length) invalid()
  return root
}

function jsonServerMap(text: string, target: CliTarget, jsonc: boolean) {
  const root = parseJson(text, jsonc)
  let current = root
  const path = target === 'claude-code' ? ['mcpServers'] : ['mcp']
  if (target === 'opencode') {
    const mcp = root.properties?.get('mcp')
    if (!mcp || mcp.properties?.has('servers') || mcp.properties?.size === 0) path.push('servers')
  }
  for (const [index, key] of path.entries()) {
    const next = current.properties?.get(key)
    if (!next) return { current, remaining: path.slice(index) }
    if (!next.properties) invalid()
    current = next
  }
  return { current, remaining: [] }
}

function jsonDefinition(text: string, node: Value | undefined, target: CliTarget): string | undefined {
  const properties = node?.properties
  if (!properties) return
  const opencode = target === 'opencode'
  const allowed = opencode ? ['type', 'url', 'enabled', 'disabled'] : ['type', 'url']
  if ([...properties.keys()].some(key => !allowed.includes(key))) return
  function scalar(field: string): unknown {
    const item = properties?.get(field)
    if (!item || !/^(?:"|true$|false$)/u.test(text.slice(item.start, item.end))) return
    return JSON.parse(text.slice(item.start, item.end))
  }
  if (scalar('type') !== (opencode ? 'remote' : 'http') && (opencode || scalar('type') !== 'streamable-http')) return
  if (properties.has('enabled') && scalar('enabled') !== true || properties.has('disabled') && scalar('disabled') !== false) return
  return publicHttps(scalar('url'))
}

interface TomlStatement {
  text: string
  bracketed: boolean
}

// Read only key and table tokens for the selected path. Strings, comments and
// multiline arrays outside its table stay opaque and are carried byte for byte.
function* tomlStatements(source: string): Generator<TomlStatement> {
  const token = /"""(?:\\[\s\S]|"(?!"")|[^"\\])*"{3,5}|'''(?:'(?!'')|[^'])*'{3,5}|"(?:\\[^\r\n]|[^"\\\r\n])*"|'[^'\r\n]*'|#[^\r\n]*|\r?\n|[\[\]{}]|[^"'#[\]{}\r\n]+/gy
  let offset = source.charCodeAt(0) === 0xfeff ? 1 : 0
  let statement = ''
  let bracketed = false
  const brackets: string[] = []
  while (offset < source.length) {
    token.lastIndex = offset
    const part = token.exec(source)?.[0]
    if (!part) invalid()
    offset = token.lastIndex
    if (part.startsWith('#')) continue
    if (part.endsWith('\n') && (part === '\n' || part === '\r\n') && !brackets.length) {
      if (statement.trim()) yield { text: statement.trim(), bracketed }
      statement = ''
      bracketed = false
      continue
    }
    if (part === '[' || part === '{') {
      if (!statement.trim() && part === '[') bracketed = true
      brackets.push(part === '[' ? ']' : '}')
    } else if ((part === ']' || part === '}') && brackets.pop() !== part) invalid()
    statement += part
  }
  if (brackets.length) invalid()
  if (statement.trim()) yield { text: statement.trim(), bracketed }
}

function tomlKey(text: string): string[] {
  const part = /\s*([A-Za-z0-9_-]+|"(?:\\.|[^"\\])*"|'[^']*')\s*(\.|$)/gy
  const keys: string[] = []
  for (let offset = 0; offset < text.length;) {
    part.lastIndex = offset
    const match = part.exec(text)
    if (!match || (match[2] === '.' && part.lastIndex === text.length)) invalid()
    const name = match[1]
    try { keys.push(name.startsWith('"') ? JSON.parse(name) : name.startsWith("'") ? name.slice(1, -1) : name) }
    catch { invalid() }
    offset = part.lastIndex
  }
  if (!keys.length) invalid()
  return keys
}

function tomlServer(source: string, name: string): { exists: boolean; url?: string } {
  let table: string[] = []
  let exists = false
  let clean = true
  let url: string | undefined
  const fields = new Set<string>()
  for (const statement of tomlStatements(source)) {
    const line = statement.text
    if (statement.bracketed) {
      const array = line.startsWith('[[')
      if (!line.endsWith(array ? ']]' : ']')) invalid()
      table = tomlKey(line.slice(array ? 2 : 1, array ? -2 : -1))
      if (table[0] === 'mcp_servers' && array) invalid()
      if (table[0] === 'mcp_servers' && table[1] === name) {
        if (exists && table.length === 2) invalid()
        exists = true
        if (table.length > 2) clean = false
      }
      continue
    }
    const keyEnd = /^(?:[^="'"]|"(?:\\.|[^"\\])*"|'[^']*')*=/u.exec(line)?.[0].length
    if (keyEnd === undefined) invalid()
    const path = [...table, ...tomlKey(line.slice(0, keyEnd - 1))]
    if (path[0] !== 'mcp_servers') continue
    if (path.length === 1) invalid()
    if (path[1] !== name) continue
    exists = true
    const field = path[2]
    if (path.length !== 3 || fields.has(field)) { clean = false; continue }
    fields.add(field)
    const value = line.slice(keyEnd).trim()
    if (field === 'enabled' && value === 'true') continue
    if (field !== 'url') { clean = false; continue }
    if (/^"https:\/\/[ -~]+"$/u.test(value) || /^'https:\/\/[ -~]+'$/u.test(value)) url = publicHttps(value.slice(1, -1))
  }
  return { exists, url: clean ? url : undefined }
}

export function readPortableServer(source: string, target: CliTarget, name: string, jsonc: boolean): PortableServer {
  if (!isServerName(name)) throw new McpSyncError('entry-not-portable')
  const url = target === 'codex' ? tomlServer(source, name).url : (() => {
    const { current, remaining } = jsonServerMap(source, target, jsonc)
    return remaining.length === 0 ? jsonDefinition(source, current.properties?.get(name), target) : undefined
  })()
  if (!url) throw new McpSyncError('entry-not-portable')
  return { name, url }
}

export function planInsertion(source: string | undefined, target: CliTarget, server: PortableServer, jsonc: boolean): Insertion | undefined {
  const { name, url } = server
  const eol = source?.includes('\r\n') ? '\r\n' : '\n'
  if (target === 'codex') {
    const existing = tomlServer(source ?? '', name)
    if (existing.exists) {
      if (existing.url === url) return
      throw new McpSyncError('entry-conflict')
    }
    return {
      offset: source?.length ?? 0,
      text: (source ? (source.endsWith('\n') ? eol : eol + eol) : '')
        + '[mcp_servers.' + JSON.stringify(name) + ']' + eol + 'url = ' + JSON.stringify(url) + eol,
    }
  }
  const opencode = target === 'opencode'
  const document = source ?? '{}'
  const { current, remaining } = jsonServerMap(document, target, jsonc)
  const existing = remaining.length === 0 ? current.properties?.get(name) : undefined
  if (existing) {
    if (jsonDefinition(document, existing, target) === url) return
    throw new McpSyncError('entry-conflict')
  }
  let item: Record<string, unknown> = { [name]: { type: opencode ? 'remote' : 'http', url } }
  for (const key of [...remaining].reverse()) item = { [key]: item }
  const fields = JSON.stringify(item).slice(1, -1)
  if (source === undefined) return { offset: 0, text: '{' + fields + '}' + eol }
  const offset = current.lastValueEnd ?? current.start + 1
  return { offset, text: (current.lastValueEnd === undefined ? '' : ',') + eol + fields }
}
