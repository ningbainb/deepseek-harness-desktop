/** Shared, deterministic checks run locally even when no text model is available. */
export const DELIVERY_PATH = '/api/dsh-task-board/v3/delivery'
export const DELIVERY_MAX_TOKENS = 1024
export const DELIVERY_TERMS_LIMIT = 256

export interface DeliveryEvidence {
  prompt: string
  answer: string
  proof: string
  tools: number
  errors: number
}

export interface DeliveryCriteria {
  json: boolean
  terms: string
}

/** Explicit, owner-only preferences. No model, answer or approval is retained. */
export interface DeliveryChecklist {
  revision: number
  rules: (DeliveryCriteria & { fields: string }) | null
}

export function parseDeliveryChecklist(input: unknown): DeliveryChecklist | undefined {
  if (!input || typeof input !== 'object' || Object.keys(input).length !== 2) return
  const { revision, rules } = input as DeliveryChecklist
  if (!Number.isSafeInteger(revision) || revision < 0) return
  if (rules === null) return { revision, rules: null }
  if (!rules || typeof rules !== 'object' || Object.keys(rules).length !== 3) return
  const { terms, json, fields } = rules
  if (typeof terms !== 'string' || typeof fields !== 'string' || typeof json !== 'boolean'
    || terms.length > DELIVERY_TERMS_LIMIT || fields.length > DELIVERY_TERMS_LIMIT
    || (!json && (!terms.trim() || fields))) return
  return { revision, rules: { terms, json, fields } }
}

export type ReviewRole = 'coverage' | 'consistency' | 'verify'
export interface DeliveryFinding {
  role: ReviewRole
  verdict: 'pass' | 'revise' | 'uncertain'
  note: string
  quote: string
}

export interface DeliveryReport {
  status: 'pass' | 'revised' | 'manual' | 'budget' | 'incomplete'
  findings: DeliveryFinding[]
  calls: number
  metered: number
  input: number
  output: number
  revision?: string
}

export function suggestCriteria(prompt: string): DeliveryCriteria {
  return {
    json: /(?:输出|返回|生成|答复|提供|用|以)\s*(?:有效|合法|严格|纯|原始|标准)*\s*json\b|\b(?:output|return|respond with|give me|produce|provide)\s+(?:(?:only|valid|raw|strict|a|pure|as)\s+)*json\b|\bjson\s+only\b/iu.test(prompt),
    terms: '',
  }
}

function validJson(value: string): boolean {
  try { JSON.parse(value); return true } catch { return false }
}

/** Never reserialize the payload: numeric IDs can exceed JS integer precision. */
export function unfenceJson(text: string): string | undefined {
  const match = /^\x60{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}$/iu.exec(text.trim())
  if (match && validJson(match[1]!)) return match[1]!
}

export function checkDelivery(answer: string, criteria: DeliveryCriteria) {
  const terms = [...new Set(criteria.terms.split(/[\r\n]+/u).map(term => term.trim()).filter(Boolean))]
  const missing = terms.filter(term => !answer.includes(term))
  const invalidJson = criteria.json && !validJson(answer)
  return { missing, invalidJson, passed: !missing.length && !invalidJson }
}

/** Extra local criteria stay outside the shared model request and receipt. */
export function checkLocalDelivery(text: string, criteria: DeliveryCriteria, fields: string) {
  const checks = checkDelivery(text, criteria)
  const keys = criteria.json ? [...new Set(fields.split(/[\r\n]+/u).map(key => key.trim()).filter(Boolean))] : []
  let needsObject = false
  let missingKeys: string[] = []
  if (keys.length && !checks.invalidJson) {
    const value: unknown = JSON.parse(text)
    if (!value || typeof value !== 'object' || Array.isArray(value)) needsObject = true
    else missingKeys = keys.filter(key => !Object.hasOwn(value, key))
  }
  return { ...checks, needsObject, missingKeys, passed: checks.passed && !needsObject && !missingKeys.length }
}

interface ChangedLine { kind: 'removed' | 'added'; line: number; text: string }

/** Trim common edges first. Large unmatched regions use one block replacement
 * instead of a quadratic allocation. The full suggestion remains copyable. */
export function deliveryChanges(before: string, after: string) {
  const from = before.split(/\r\n?|\n/u)
  const to = after.split(/\r\n?|\n/u)
  let start = 0
  while (start < from.length && from[start] === to[start]) start++
  let endA = from.length
  let endB = to.length
  while (endA > start && endB > start && from[endA - 1] === to[endB - 1]) { endA--; endB-- }

  const width = endB - start + 1
  const cells = (endA - start + 1) * width
  const block = cells > 65_536
  const lengths = block ? undefined : new Uint16Array(cells)
  const offset = (a: number, b: number) => (a - start) * width + b - start
  if (lengths) {
    for (let a = endA - 1; a >= start; a--) {
      for (let b = endB - 1; b >= start; b--) {
        const i = offset(a, b)
        lengths[i] = from[a] === to[b] ? 1 + lengths[i + width + 1]! : Math.max(lengths[i + width]!, lengths[i + 1]!)
      }
    }
  }

  const changes: ChangedLine[] = []
  let removed = 0
  let added = 0
  let a = start
  let b = start
  while (a < endA || b < endB) {
    if (lengths && a < endA && b < endB && from[a] === to[b]) { a++; b++; continue }
    if (a < endA && (!lengths || b === endB || lengths[offset(a + 1, b)]! >= lengths[offset(a, b + 1)]!)) {
      if (removed < 48) changes.push({ kind: 'removed', line: a + 1, text: from[a]! })
      removed++
      a++
    } else {
      if (added < 48) changes.push({ kind: 'added', line: b + 1, text: to[b]! })
      added++
      b++
    }
  }
  return { changes, removed, added, block, omitted: removed + added - changes.length }
}

/** Identical requirements and repeated numbers do not create extra reviewer work. */
export function reviewPlan({ prompt, answer, errors }: DeliveryEvidence): ReviewRole[] {
  const requirements = new Set(prompt.split(/[\r\n;；。!?！？]+/u)
    .map(item => item.replace(/^\s*(?:\d+[.)、]|[-*])\s*/u, '').trim().toLowerCase()).filter(Boolean))
  const numbers = new Set(answer.match(/\d+(?:\.\d+)?/gu))
  return requirements.size >= 3 || numbers.size >= 3 || errors > 0 || answer.length >= 1200
    ? ['coverage', 'consistency'] : ['coverage']
}
