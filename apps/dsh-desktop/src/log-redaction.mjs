const COOKIE_HEADER = /^([ \t]*(?:\[[\w-]+\][ \t]*)*(?:Set-Cookie|Cookie)[ \t]*:[ \t]*)[^\r\n]+/gimu
const AUTHORIZATION_HEADER = /(\bAuthorization[ \t]*:[ \t]*(?:Bearer|Basic)[ \t]+)(?:\\[^\r\n]|[^\s'",;\\])+/giu
const URL_CREDENTIALS = /(:\/\/)[^/?#\s"'<>]+@/gu
const SENSITIVE_QUERY = /([?&](?:token|access_token|auth_token|api_key|apikey|key|secret|password)=)(?:\\[^\r\n]|[^&#\s"'<>\\])+/giu
const sensitiveSuffix = /token|secret|password|passwd|passphrase|credential|api[_-]?key|access[_-]?key|private[_-]?key|cookie|authorization/.source
const hasCredentialMarker = new RegExp(sensitiveSuffix + '|' + /:\/\/|[?&]key=/.source, 'iu')
const fieldPattern = '(' + sensitiveSuffix + ')' + /((?:\\?["'])?)[ \t\r\n]*([:=])[ \t]*/.source
const pendingKey = new RegExp(/(?:^|[,{])[ \t]*["'][\w-]*/.source + '(?:' + sensitiveSuffix + ')' + /["'][ \t]*$/.source, 'iu')
const potentialContinuation = new RegExp('(?:' + sensitiveSuffix + ')' + /(?:["']?[ \t]*[:=][ \t]*(?:[[{]|$)|["'][ \t]*$)/.source, 'imu')

function quotedEnd(text, start) {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === text[start]) return i + 1
    if (text[i] === '\r' || text[i] === '\n') return i
    if (text[i] === '\\') i++
  }
  return text.length
}

// Skip one structured value without parsing/re-serializing neighbouring JSON or rounding its numbers.
function containerEnd(text, start, state) {
  let depth = state?.depth ?? 0
  for (let i = start; i < text.length; i++) {
    const char = text[i]
    if (char === '"' || char === "'") i = quotedEnd(text, i) - 1
    else if (char === '{' || char === '[') depth++
    else if ((char === '}' || char === ']') && --depth === 0) {
      if (state) state.depth = 0
      return i + 1
    }
  }
  if (state) state.depth = depth
  return text.length
}

function redactFields(text, inspectJsonStrings, state) {
  const fields = new RegExp(fieldPattern, 'giu')
  const jsonScalar = /[^\s,}\]]+/uy
  const queryValue = /[^&#\s"'<>]+/uy
  const plainValue = /(?:(?![,;](?=\s|$|[\w-]+[=:])|["'](?=\s*[,}\]]))\S)+/uy
  // An assignment may be text inside a JSON string. Its value ends before the
  // string's closing quote, even when that assignment's own value is empty.
  let stringStart = -1
  let stringEnd = 0
  function valueLimit(index) {
    while (stringEnd <= index) {
      stringStart = text.indexOf('"', stringEnd)
      stringEnd = stringStart < 0 ? text.length + 1 : quotedEnd(text, stringStart)
    }
    return stringStart >= 0 && stringStart < index && text[stringEnd - 1] === '"'
      ? stringEnd - 1 : text.length
  }
  let output = ''
  let previous = 0
  let field
  while ((field = fields.exec(text)) !== null) {
    const [, suffix, quote, delimiter] = field
    let nameStart = field.index
    while (nameStart > 0 && /[\w-]/u.test(text[nameStart - 1])) nameStart--
    const property = Boolean(quote && text[nameStart - 1] === quote && delimiter === ':')
    const embeddedKey = quote.length === 2 && inspectJsonStrings
    if (!embeddedKey && !property && (quote || suffix.toLowerCase() === 'authorization')) continue
    let start = fields.lastIndex
    if (property) while (start < text.length && /\s/u.test(text[start])) start++
    const limit = property || !inspectJsonStrings ? text.length : valueLimit(field.index)
    if (limit < text.length && stringStart >= previous) {
      // Decode only this string. Re-encoding an edited value keeps its quotes
      // and escapes valid without changing neighbouring fields or rounding numbers.
      try {
        const original = JSON.parse(text.slice(stringStart, stringEnd))
        const masked = sanitizeText(original, false)
        if (masked !== original) {
          output += text.slice(previous, stringStart) + JSON.stringify(masked)
          previous = stringEnd
        }
        fields.lastIndex = stringEnd
        continue
      } catch { /* Incomplete log strings still use the bounded text path below. */ }
    }
    if (embeddedKey && limit === text.length) continue
    if (start >= limit) {
      if (property && state) {
        state.awaitValue = true
        output += text.slice(previous, start) + quote + '[redacted]' + quote
        previous = start
      }
      continue
    }
    const first = text[start]
    let end
    if (first === '"' || first === "'") {
      end = quotedEnd(text, start)
    } else if (first === '{' || (first === '[' && !text.startsWith('[redacted]', start))) {
      end = containerEnd(text, start, state)
    } else {
      const query = text[nameStart - 1] === '?' || text[nameStart - 1] === '&'
      const value = property ? jsonScalar : query ? queryValue : plainValue
      value.lastIndex = start
      if (!value.exec(text)) continue
      end = value.lastIndex
    }
    end = Math.min(end, limit)
    output += text.slice(previous, start) + (property ? quote + '[redacted]' + quote : '[redacted]')
    previous = end
    fields.lastIndex = end
  }
  return previous === 0 ? text : output + text.slice(previous)
}

function sanitizeText(value, inspectJsonStrings, state) {
  const text = String(value).replaceAll('\u0000', '')
  if (!hasCredentialMarker.test(text)) return text
  const masked = text
    .replace(COOKIE_HEADER, '$1[redacted]')
    .replace(AUTHORIZATION_HEADER, '$1[redacted]')
    .replace(URL_CREDENTIALS, '$1[redacted]@')
    .replace(SENSITIVE_QUERY, '$1[redacted]')
  return redactFields(masked, inspectJsonStrings, state)
}

export function sanitizeLogLine(value) {
  return sanitizeText(value, true)
}

// One instance belongs to one child pipe. Keep only parser state, never earlier secret text.
export function createLogStreamSanitizer() {
  const state = { depth: 0, awaitValue: false, awaitColon: false }
  function maskFields(text) {
    if (!hasCredentialMarker.test(text)) return text
    const masked = sanitizeText(text, true, state)
    state.awaitColon = !state.depth && !state.awaitValue && pendingKey.test(text)
    return masked
  }
  return line => {
    const text = String(line).replaceAll('\u0000', '')
    if (state.awaitColon) {
      if (!text.trim()) return text
      state.awaitColon = false
      if (/^\s*:/u.test(text)) {
        const key = '"secret"'
        return maskFields(key + text).slice(key.length)
      }
    }
    if (state.depth || state.awaitValue) {
      // A valid JSON continuation starts with punctuation, a quoted member or a JSON scalar.
      // A new ordinary diagnostic terminates an unfinished record on this pipe.
      if (!text.trim()) return text
      const logTag = /^\s*\[(?!true\]|false\]|null\])[a-z][\w.-]*\](?:\s|\[|$)/iu.test(text)
      if (logTag || !/^\s*(?:[{}\[\]",']|-?\d|(?:true|false|null)\b)/u.test(text)) {
        state.depth = 0
        state.awaitValue = false
      } else if (state.awaitValue) {
        state.awaitValue = false
        const field = '"secret":'
        return maskFields(field + text).slice(field.length)
      } else {
        const end = containerEnd(text, 0, state)
        return '[redacted]' + maskFields(text.slice(end))
      }
    }
    return maskFields(text)
  }
}

/** Reconstruct old Runtime pipe records while preserving other diagnostics interleaved between them. */
export function sanitizeLogHistory(text) {
  if (!potentialContinuation.test(text) || !/^\[(?:stdout|stderr)\] /mu.test(text)) return sanitizeLogLine(text)
  const result = []
  const plain = []
  const streams = new Map()
  const flushPlain = () => {
    if (plain.length) result.push(sanitizeLogLine(plain.join('\n')))
    plain.length = 0
  }
  for (const line of text.split(/\r?\n/u)) {
    const framed = /^\[(stdout|stderr)\] (.*)$/u.exec(line)
    if (!framed) {
      if (line.startsWith('[process] exited ')) streams.clear()
      plain.push(line)
      continue
    }
    flushPlain()
    const [, stream, body] = framed
    if (!streams.has(stream)) streams.set(stream, createLogStreamSanitizer())
    const masked = streams.get(stream)(body)
    result.push(masked === body ? line : '[' + stream + '] ' + masked)
  }
  flushPlain()
  return result.join('\n')
}
