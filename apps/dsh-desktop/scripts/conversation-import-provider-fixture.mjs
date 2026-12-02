import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'

const catalog = { object: 'list', data: [{ id: 'offline', object: 'model', owned_by: 'isolated-fixture' }] }
const balance = { is_available: true, balance_infos: [{ currency: 'USD', total_balance: '1.00', granted_balance: '1.00', topped_up_balance: '0.00' }] }
const subscription = { object: 'billing_subscription', hard_limit_usd: 1, soft_limit_usd: 1 }
const billingUsage = { object: 'list', total_usage: 0, data: [] }
// These are the metadata routes recognized by the model catalog and live-stats balance service.
const metadata = new Map([
  ['/models', catalog], ['/v1/models', catalog], ['/user/balance', balance],
  ['/v1/usage', { mode: 'unrestricted', isValid: true, unit: 'USD', balance: 1 }],
  ['/dashboard/billing/subscription', subscription], ['/v1/dashboard/billing/subscription', subscription],
  ['/dashboard/billing/usage', billingUsage], ['/v1/dashboard/billing/usage', billingUsage],
])
const safeNames = new Set([...metadata.keys(), ...['/chat/completions', '/completions', '/embeddings', '/responses', '/messages']
  .flatMap(path => [path, '/v1' + path])])

// Digest of the full, fixed system instruction in the pinned Prompt Pilot 1.2.3 package.
const PROMPT_PILOT_DIGEST = 'e73266c5a1a3f25ea064cacb86a16640d0c788d872c6d764432c615108143f78'
export function hasPromptPilotInstruction(body) {
  const instructions = [body?.system, body?.instructions]
  if (Array.isArray(body?.messages)) for (const message of body.messages) {
    if (message?.role === 'system' || message?.role === 'developer') instructions.push(message.content)
  }
  return instructions.some(value => {
    const parts = Array.isArray(value) ? value.map(block => block?.text) : [value]
    return parts.some(text => typeof text === 'string' && createHash('sha256').update(text).digest('hex') === PROMPT_PILOT_DIGEST)
  })
}

// Diagnostics never return text from the request, including purpose names or tool identifiers.
function classifyBody(chunks, texts) {
  if (!chunks) return { shape: 'over-limit' }
  let body
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return { shape: 'not-json' } }
  if (!body || typeof body !== 'object') return { shape: 'other' }
  const messages = Array.isArray(body.messages) ? body.messages : Array.isArray(body.input) ? body.input : []
  const acceptedRoles = new Set(['system', 'developer', 'user', 'assistant', 'tool'])
  const sourceRoles = new Set(), verbatimRoles = new Set(), roles = new Set()
  const instructions = [body.system, body.instructions].filter(value => typeof value === 'string')
  for (const message of messages) {
    const role = acceptedRoles.has(message?.role) ? message.role : 'other'
    roles.add(role)
    const content = Array.isArray(message?.content) ? message.content.map(block => block?.text).filter(value => typeof value === 'string')
      : typeof message?.content === 'string' ? [message.content] : []
    if (role === 'system' || role === 'developer') instructions.push(...content)
    for (const part of content) {
      if (texts.some(text => part.includes(text))) sourceRoles.add(role)
      if (texts.includes(part.trim())) verbatimRoles.add(role)
    }
  }
  const patterns = {
    title: /(?:generate|write|create|produce|suggest|return|choose|derive|assign).{0,70}(?:title|session name)|(?:标题|命名)/iu,
    memory: /(?:extract|identify|store|update).{0,70}(?:memor(?:y|ies)|facts about the user)|提取.{0,8}记忆/iu,
    suggestion: /(?:suggest|propose).{0,55}(?:follow.up|next|prompt)|(?:后续|下一步)建议/iu,
    summarization: /(?:summarize the conversation|conversation summary|context compaction)|(?:会话摘要|压缩上下文)/iu,
    translation: /(?:translate|translation).{0,55}(?:text|language)|翻译/iu,
    tagging: /(?:classify|assign|extract).{0,45}(?:tags|labels|categories)|(?:打标签|分类标签)/iu,
  }
  const hint = Object.keys(patterns).filter(name => instructions.some(text => patterns[name].test(text)))
  const purpose = ['session-title', 'compaction', 'memory', 'suggestion', 'embedding', 'chat'].includes(body.purpose)
    ? body.purpose : typeof body.purpose === 'string' ? 'other' : 'not-supplied'
  const tokenCap = body.max_completion_tokens ?? body.max_output_tokens ?? body.max_tokens
  const toolCount = Array.isArray(body.tools) ? body.tools.length : 0
  return { shape: 'json', purpose, promptPilotInstruction: hasPromptPilotInstruction(body), instructionHints: hint, roles: [...roles], sourceRoles: [...sourceRoles],
    verbatimSourceRoles: [...verbatimRoles], tools: toolCount === 0 ? 'none' : toolCount === 1 ? 'one' : 'multiple',
    tokenCap: tokenCap === 1 ? 'one' : Number.isSafeInteger(tokenCap) ? 'other' : 'not-supplied', stream: body.stream === true }
}

/** Records metadata only. Neither body bytes, header values, nor unrecognized URL text leave the handler. */
export function createImportProviderProbe(getPhase, texts, { classify = false } = {}) {
  const records = [], denied = []
  const needles = texts.flatMap(text => [text, encodeURIComponent(text), encodeURIComponent(text).replace(/%20/gu, '+')])
  const overlap = Math.max(...needles.map(text => text.length))
  const matches = value => needles.some(text => value.includes(text))
  const server = createServer(async (request, response) => {
    const phase = getPhase()
    const target = new URL(request.url, 'http://127.0.0.1')
    const path = target.pathname
    let containsSourceText = matches(request.url) || [...target.searchParams].some(([key, value]) => matches(key) || matches(value))
      || request.rawHeaders.some(header => matches(header))
    let carry = '', bytes = 0, complete = false
    let chunks = classify && request.method === 'POST' ? [] : undefined
    try {
      for await (const chunk of request) {
        bytes += chunk.length
        if (bytes > 256 * 1024) chunks = undefined
        if (chunks) chunks.push(chunk)
        const part = carry + chunk.toString('utf8')
        containsSourceText ||= matches(part)
        carry = part.slice(-overlap)
      }
      complete = true
    } catch {
      // An interrupted upload is rejected even when it used an allowed path.
    } finally {
      const record = { phase, method: request.method, path: safeNames.has(path) ? path : '<unrecognized path>', containsSourceText }
      if (classify && request.method === 'POST') record.classification = classifyBody(chunks, texts)
      records.push(record)
      const allowed = complete && request.method === 'GET' && metadata.has(path) && bytes === 0 && !containsSourceText
      if (!allowed) denied.push(record)
      response.writeHead(allowed ? 200 : 403, { 'content-type': 'application/json' })
        .end(JSON.stringify(allowed ? metadata.get(path) : { error: 'unexpected request to isolated import fixture' }))
    }
  })
  return { server, records, assertNoUnexpectedRequests() {
    assert.deepEqual(denied, [], 'Import sent a request outside the read-only metadata allowlist, or sent source text')
  } }
}
