const COOKIE_HEADER = /^([ \t]*(?:\[[\w-]+\][ \t]*)*(?:Set-Cookie|Cookie)[ \t]*:[ \t]*)[^\r\n]+/gimu
const AUTHORIZATION_HEADER = /(\bAuthorization[ \t]*:[ \t]*(?:Bearer|Basic)[ \t]+)(?:\\[^\r\n]|[^\s'",;\\])+/giu
const URL_CREDENTIALS = /(:\/\/)[^/?#\s"'<>]+@/gu
const SENSITIVE_QUERY = /([?&](?:token|access_token|auth_token|api_key|apikey|key|secret|password)=)(?:\\[^\r\n]|[^&#\s"'<>\\])+/giu

function quotedEnd(text, start) {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === text[start]) return i + 1
    if (text[i] === '\r' || text[i] === '\n') return i
    if (text[i] === '\\') i++
  }
  return text.length
}

// Skip one structured value without parsing/re-serializing neighbouring JSON or rounding its numbers.
function containerEnd(text, start) {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const char = text[i]
    if (char === '"' || char === "'") i = quotedEnd(text, i) - 1
    else if (char === '{' || char === '[') depth++
    else if ((char === '}' || char === ']') && --depth === 0) return i + 1
  }
  return text.length
}

function redactFields(text, inspectJsonStrings = true) {
  const fields = /(token|secret|password|passwd|passphrase|credential|api[_-]?key|access[_-]?key|private[_-]?key|cookie|authorization)(["']?)[ \t\r\n]*([:=])[ \t]*/giu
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
    if ((quote && !property) || (!property && suffix.toLowerCase() === 'authorization')) continue
    let start = fields.lastIndex
    if (property) while (start < text.length && /\s/u.test(text[start])) start++
    const limit = property || !inspectJsonStrings ? text.length : valueLimit(field.index)
    if (limit < text.length && stringStart >= previous) {
      // Decode only this string. Re-encoding an edited value keeps its quotes
      // and escapes valid without changing neighbouring fields or rounding numbers.
      try {
        const original = JSON.parse(text.slice(stringStart, stringEnd))
        const masked = redactFields(original, false)
        if (masked !== original) {
          output += text.slice(previous, stringStart) + JSON.stringify(masked)
          previous = stringEnd
        }
        fields.lastIndex = stringEnd
        continue
      } catch { /* Incomplete log strings still use the bounded text path below. */ }
    }
    if (start >= limit) continue
    const first = text[start]
    let end
    if (first === '"' || first === "'") {
      end = quotedEnd(text, start)
    } else if (first === '{' || (first === '[' && !text.startsWith('[redacted]', start))) {
      end = containerEnd(text, start)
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

export function sanitizeLogLine(value) {
  const text = String(value).replaceAll('\u0000', '')
    .replace(COOKIE_HEADER, '$1[redacted]')
    .replace(AUTHORIZATION_HEADER, '$1[redacted]')
    .replace(URL_CREDENTIALS, '$1[redacted]@')
    .replace(SENSITIVE_QUERY, '$1[redacted]')
  return redactFields(text)
}
