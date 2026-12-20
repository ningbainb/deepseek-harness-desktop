export interface DlpRules {
  apiKeys: boolean
  privateKeys: boolean
  connectionStrings: boolean
  highEntropy: boolean
  piiAndInternalNet: boolean
}

export const defaultRules: DlpRules = {
  apiKeys: true, privateKeys: true, connectionStrings: true, highEntropy: false, piiAndInternalNet: false,
}

const documentationPlaceholders = new Set([
  'YOUR_API_KEY', 'YOUR_ACCESS_TOKEN', 'YOUR_AUTH_TOKEN', 'YOUR_PASSWORD', 'YOUR_CLIENT_SECRET',
])

export interface Finding {
  start: number
  end: number
  rule: keyof DlpRules
}

export function entropy(value: string): number {
  const counts = new Map<string, number>()
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  let bits = 0
  for (const count of counts.values()) {
    const p = count / value.length
    bits -= p * Math.log2(p)
  }
  return bits
}

export function scanDlp(text: string, rules: DlpRules = defaultRules): Finding[] {
  const matches: Finding[] = []
  function collect(rule: keyof DlpRules, pattern: RegExp, accept?: (value: string, index: number) => boolean) {
    if (!rules[rule]) return
    for (const m of text.matchAll(pattern)) {
      if (!accept || accept(m[0], m.index)) matches.push({ start: m.index, end: m.index + m[0].length, rule })
    }
  }
  collect('privateKeys', /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[ \t]*(?:\r?\n|\\(?:r\\)?n)(?:(?!-----BEGIN )[\s\S])*?(?:\r?\n|\\(?:r\\)?n)[ \t]*-----END \1-----/g)
  // A clipped tool result can omit the footer. Keep prose following the
  // payload intact, and leave a standalone marker in documentation alone.
  collect('privateKeys', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[ \t]*(?:\r?\n|\\(?:r\\)?n)[ \t]*[A-Za-z0-9+/]{16,}={0,2}(?:[ \t]*(?:\r?\n|\\(?:r\\)?n)[ \t]*[A-Za-z0-9+/]{16,}={0,2})*/g)
  collect('connectionStrings', /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis(?:s)?|amqps?|mssql):\/\/[^\s/@:]+:[^\s/@]+@[^\s"'<>]+/gi)
  collect('apiKeys', /\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[\w]{24,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[\w-]{12,}|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|mfa\.[\w-]{20,}|[A-Za-z0-9_-]{24,28}\.[\w-]{6}\.[\w-]{25,})\b/g)
  collect('apiKeys', /(?<=\b(?:api[_-]?key|token|secret|password|authorization|cloudflare_api_token)["']?\s{0,8}[:=]\s{0,8}["']?(?:Bearer )?)[\w.+/=-]{12,}/gi,
    (value, index) => !isDocumentationPlaceholder(text, index, value) && !isEnvironmentReference(text, index, value))
  collect('highEntropy', /[A-Za-z0-9_+/=-]{24,}/g, s => /[a-zA-Z]/.test(s) && /\d/.test(s) && entropy(s) >= 4.4)
  collect('piiAndInternalNet', /\b(?:1[3-9]\d{9}|\d{17}[\dXx]|(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d{1,3}){2})\b/g,
    s => !s.includes('.') || s.split('.').every(n => Number(n) <= 255))
  const merged: Finding[] = []
  for (const hit of matches.sort((a, b) => a.start - b.start || b.end - a.end)) {
    const prior = merged.at(-1)
    if (prior && hit.start < prior.end) prior.end = Math.max(prior.end, hit.end)
    else merged.push(hit)
  }
  return merged
}

function isDocumentationPlaceholder(text: string, index: number, value: string): boolean {
  if (!documentationPlaceholders.has(value)) return false
  const valueStart = text.slice(index - 7, index).toLowerCase() === 'bearer ' ? index - 7 : index
  const quote = text[valueStart - 1]
  const end = index + value.length
  const next = text[end]
  if (quote === '"' || quote === "'") return next === quote
  if (next === '`') {
    const prefix = text.slice(Math.max(0, valueStart - 128), valueStart)
    return /`[\w-]+[ \t]*[:=][ \t]*$/u.test(prefix) && /^[\s.,;:!?)]?$/u.test(text[end + 1] ?? '')
  }
  return next === undefined || /^\s$/u.test(next)
}

function isEnvironmentReference(text: string, index: number, value: string): boolean {
  if (!/^process\.env\.[A-Z_][A-Z0-9_]*$/u.test(value)) return false
  // Only unquoted references in a declaration or object property qualify.
  // A credential field in a log or a structured tool argument stays covered.
  const prefix = text.slice(Math.max(0, index - 128), index)
  if (!/(?:\b(?:const|let|var)[ \t]+\w+[ \t]*=|\{[ \t\r\n]*\w+[ \t]*:)[ \t]*$/u.test(prefix)) return false
  const suffix = text.slice(index + value.length)
  return /^[ \t]*(?:[;,}\r\n]|$)/u.test(suffix)
}

export function redactDlp(text: string, findings: Finding[], mapping = new Map<string, string>()): string {
  let result = ''
  let offset = 0
  const existing = new Set(text.match(/\{\{REDACTED_SECRET_\d+\}\}/g))
  let seq = mapping.size + 1
  for (const hit of findings) {
    let token: string
    do { token = '{{REDACTED_SECRET_' + seq++ + '}}' } while (mapping.has(token) || existing.has(token))
    mapping.set(token, text.slice(hit.start, hit.end))
    result += text.slice(offset, hit.start) + token
    offset = hit.end
  }
  return result + text.slice(offset)
}
