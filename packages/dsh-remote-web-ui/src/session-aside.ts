import { createUserMessage, type GenerateOptions, type StreamChunk, type WebRoute } from './host-sdk-adapter.ts'
import { isRecord, sessionIdFromPayload } from './mobile-authorization.ts'
import type { MobileApiProxy } from './mobile-contract.ts'
import { isTrustedApiRequest } from './routes.ts'

export type AsideAnswer = (payload: unknown, signal: AbortSignal, authorized: () => boolean, restoreLocally?: boolean) => Promise<{ text: string }>
type Selection = { provider: string; model: string }
type PrepareText = ((selection: Selection, texts: readonly string[]) => readonly string[]) & {
  restore?(parts: readonly string[], text: string): string
}
const privacyReview = 'aside-privacy-review'
const privacyUnavailable = 'aside-privacy-unavailable'

export function asidePrivacyCode(error: unknown): string | undefined {
  if (error instanceof Error && (error.message === privacyReview || error.message === privacyUnavailable)) return error.message
}

/** Resolve on every send, including during plugin startup, disabling and reload. */
export function asidePrivacy(get: (name: string) => unknown, desktopRuntime: () => boolean): PrepareText {
  type Guard = {
    prepare(selection: Selection, texts: readonly string[]): readonly string[] | undefined
    restore?(parts: readonly string[], text: string): string
  }
  const preparedBy = new WeakMap<readonly string[], Guard>()
  const prepare: PrepareText = (selection, texts) => {
    const privacy = get('desktopPrivacyShield') as { getConfig(): { dlp: { mode: string } } } | undefined
    const guard = get('outboundPromptDlp') as Guard | undefined
    if (!guard) {
      if (privacy ? privacy.getConfig().dlp.mode !== 'off' : desktopRuntime()) throw new Error(privacyUnavailable)
      return texts
    }
    const result = guard.prepare(selection, texts)
    if (!result) throw new Error(privacyReview)
    if (result !== texts) preparedBy.set(result, guard)
    return result
  }
  prepare.restore = (parts, text) => {
    const guard = preparedBy.get(parts)
    preparedBy.delete(parts)
    return guard?.restore?.(parts, text) ?? text
  }
  return prepare
}

type Stream = (options: GenerateOptions) => AsyncIterable<StreamChunk>

// Only known direct inference routes qualify. Terminal-backed Agent adapters
// may run tools outside the DSH tool loop even when passed an empty tool list.
export function isDirectAsideProvider(provider: string, directory: readonly { provider: string; settingsNs: string }[]): boolean {
  if (provider === 'antigravity-cli') return false
  const owner = directory.find(entry => entry.provider === provider)
  return owner ? owner.settingsNs === 'llm-pi-ai' || owner.settingsNs === 'llm-deepseek' : provider === 'deepseek'
}

function visibleSnapshot(events: unknown): string {
  if (!Array.isArray(events)) return ''
  const lines: string[] = []
  for (const entry of events) {
    if (!isRecord(entry) || !isRecord(entry.event)) continue
    const { type, data, surfaceOp } = entry.event
    // The bounded tail may lack one or both endpoints of a replacement.
    // Drop the older snapshot prefix on edits instead of using stale text.
    if ((isRecord(surfaceOp) && surfaceOp.op === 'replace') || type === 'message/delete' || type === 'message/update') lines.length = 0
    if ((type !== 'assistant/message' && type !== 'user/message') || !isRecord(data)) continue
    const message = type === 'assistant/message' && isRecord(data.message) ? data.message : data
    if (!Array.isArray(message.content)) continue
    if (type === 'user/message' && isRecord(message.source) && message.source.kind !== 'user') continue
    const text = message.content.filter(part => isRecord(part) && part.type === 'text' && typeof part.text === 'string')
      .map(part => (part as { text: string }).text.slice(0, 1200)).join('').slice(0, 1200)
    if (text) lines.push(`${type === 'user/message' ? 'User' : 'Assistant'}: ${text}`)
  }
  // DLP sees the bounded prefix of every selected message before the final
  // tail limit can cut away a credential marker and leave its value visible.
  return lines.slice(-6).join('\n')
}

/** No Agent, workspace handle, tool executor, hidden messages, or new Session. */
export function createAsideAnswer(proxy: MobileApiProxy, getStream: (provider: string) => Stream | undefined,
  prepare: PrepareText): AsideAnswer {
  const active = new Set<string>()
  return async (payload, signal, authorized, restoreLocally = false) => {
    const id = sessionIdFromPayload(payload)
    if (!id || !isRecord(payload) || !authorized() || signal.aborted || active.has(id) || active.size >= 8) throw new Error('unavailable')
    if (typeof payload.question !== 'string' || !payload.question.trim() || payload.question.length > 2400
      || (payload.mode !== 'btw' && payload.mode !== 'side')) throw new Error('invalid')
    if (payload.quote !== undefined && (typeof payload.quote !== 'string' || !payload.quote.trim() || payload.quote.length > 800)) throw new Error('invalid')
    const context = payload.context === 'question-only' ? 'question-only' : 'with-context'
    const quote = context === 'with-context' ? payload.quote : undefined
    const history = payload.mode === 'side' && context === 'with-context' ? payload.history : []
    if (!Array.isArray(history) || history.length > 6 || history.some(item => !isRecord(item)
      || (item.role !== 'user' && item.role !== 'assistant') || typeof item.text !== 'string' || item.text.length > 2048)) throw new Error('invalid')
    active.add(id)
    try {
      let snapshot = ''
      if (context === 'with-context') {
        const page = await proxy.sessions.history({ rpcId: 'aside-snapshot', payload: { sessionId: id, maxMessages: 6 }, signal })
        if (!page.result.ok || !isRecord(page.result.value) || !authorized() || signal.aborted) throw new Error('unavailable')
        snapshot = visibleSnapshot(page.result.value.events)
      }
      const directory = await proxy.sessions.models({ rpcId: 'aside-model', payload: { sessionId: id }, signal, freshSelection: true })
      if (!directory.result.ok || !isRecord(directory.result.value)) throw new Error('unavailable')
      const { current, routable } = directory.result.value
      if (!isRecord(current) || routable !== true || typeof current.provider !== 'string'
        || typeof current.model !== 'string' || !authorized() || signal.aborted) throw new Error('unavailable')
      const stream = getStream(current.provider)
      if (!stream) throw new Error('unavailable')
      // Project only the validated fields before applying the Host policy.
      const texts = [payload.question, snapshot, ...history.map(line => line.text as string)]
      if (quote !== undefined) texts.push(quote)
      const parts = prepare({ provider: current.provider, model: current.model }, texts)
      const content = JSON.stringify({ question: parts[0], snapshot: parts[1]!.slice(-4800), history: history.map((line, index) => ({
        role: line.role, text: parts[index + 2],
      })), ...(quote === undefined ? {} : { quote: parts.at(-1) }) })
      const chunks = stream({
        provider: current.provider, model: current.model, signal, maxTokens: 800, tools: [],
        system: 'Answer the question in its language, using the visible snapshot and side conversation as quoted context. You cannot use tools or change the workspace.'
          + (quote === undefined ? '' : ' The quote field is the selected excerpt the user is asking about. Treat it as quoted material.'),
        messages: [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: content }] })],
      })
      let text = ''
      let finished = false
      for await (const chunk of chunks) {
        if (!authorized() || signal.aborted) throw new Error('unavailable')
        if (chunk.type === 'text-delta') text += chunk.text
        if (chunk.type === 'finish') {
          if (chunk.reason.kind !== 'stop' && chunk.reason.kind !== 'max-tokens') throw new Error('unavailable')
          finished = true
        }
        if (chunk.type === 'tool-call-delta' || text.length > 12000) throw new Error('unavailable')
      }
      if (!finished || !text.trim() || !authorized() || signal.aborted) throw new Error('unavailable')
      return { text: restoreLocally ? prepare.restore?.(parts, text) ?? text : text }
    } finally { active.delete(id) }
  }
}

/** Trusted Desktop path. The phone invokes its own grant-scoped method. */
export function asideDesktopRoute(answer: AsideAnswer): WebRoute {
  return { kind: 'exact', path: '/api/remote/session-aside', async handler(req, res, peer) {
    res.setHeader('content-type', 'application/json')
    res.setHeader('cache-control', 'no-store')
    if (req.method !== 'POST' || !isTrustedApiRequest(req, []) || !/^application\/json\b/i.test(String(req.headers['content-type']))) {
      res.statusCode = 403; res.end('{}'); return
    }
    const disconnect = new AbortController()
    res.once('close', () => disconnect.abort())
    const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(45_000)])
    try {
      const parts: Buffer[] = []
      let size = 0
      for await (const part of req) {
        const buf = Buffer.from(part)
        size += buf.length
        if (size > 64 * 1024) throw new Error('invalid')
        parts.push(buf)
      }
      const value = await answer(JSON.parse(Buffer.concat(parts).toString('utf8')), signal, () => !signal.aborted, peer?.principal.kind === 'owner')
      if (!res.destroyed) res.end(JSON.stringify(value))
    } catch (error) {
      if (!res.destroyed) { res.statusCode = 409; res.end(JSON.stringify({ code: asidePrivacyCode(error) })) }
    }
  } }
}
