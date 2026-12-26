import type { Context } from '@deepseek-ai/cordis'
import { isAgentLoopRequest, markAgentLoopRequest, type ContentBlock, type Message, type RequestMessage } from '@deepseek-ai/dsh-llm'

export interface TranscriptBalanceDiagnostic {
  readonly outcome: 'balanced' | 'stripped-trailing-assistant'
  readonly droppedCallIds: readonly string[]
  readonly droppedMessagesCount: number
}

interface ExtractedToolCall {
  id: string
  name?: string
}

export function extractToolCallsFromAssistantMessage(message: Message): ExtractedToolCall[] {
  const results: ExtractedToolCall[] = []
  if (message.role !== 'assistant') return results

  // 1. Check message.tool_calls (OpenAI style)
  const candidateToolCalls = (message as unknown as { tool_calls?: Array<{ id?: string; name?: string; function?: { name?: string } }> }).tool_calls
  if (Array.isArray(candidateToolCalls)) {
    for (const call of candidateToolCalls) {
      if (typeof call?.id === 'string' && call.id.length > 0) {
        results.push({ id: call.id, name: call.name ?? call.function?.name })
      }
    }
  }

  // 2. Check message.content (DSH ContentBlock style)
  if (Array.isArray(message.content)) {
    for (const block of message.content as ContentBlock[]) {
      if (block && typeof block === 'object' && block.type === 'tool-call') {
        const toolCallBlock = block as { id?: string; name?: string }
        if (typeof toolCallBlock.id === 'string' && toolCallBlock.id.length > 0) {
          results.push({ id: toolCallBlock.id, name: toolCallBlock.name })
        }
      }
    }
  }

  return results
}

export function balanceTranscriptMessages(
  messages: readonly RequestMessage[] | undefined,
): { messages: readonly RequestMessage[]; diagnostic?: TranscriptBalanceDiagnostic } {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { messages: messages ?? [] }
  }

  // Remove the whole incomplete suffix at once so the repaired input is stable
  // on re-entry, even for a history with multiple unfinished calls.
  let end = messages.length
  const droppedCallIds: string[] = []
  while (end > 0 && messages[end - 1]?.role === 'assistant') {
    const calls = extractToolCallsFromAssistantMessage(messages[end - 1]!)
    if (calls.length === 0) break
    for (let i = calls.length - 1; i >= 0; i--) droppedCallIds.push(calls[i]!.id)
    end--
  }
  if (end === messages.length) return { messages }
  return {
    messages: messages.slice(0, end),
    diagnostic: {
      outcome: 'stripped-trailing-assistant',
      droppedCallIds: droppedCallIds.reverse(),
      droppedMessagesCount: messages.length - end,
    },
  }
}

export function installTranscriptBalanceGuard(ctx: Context): void {
  ctx.on('llm/stream', function (options, next) {
    const balanced = balanceTranscriptMessages(options?.messages)
    if (!balanced.diagnostic) return next()
    ctx.logger?.warn?.(
      `[dsh-desktop-compat] transcript balance: dropped ${balanced.diagnostic.droppedMessagesCount} trailing message(s) with ${balanced.diagnostic.droppedCallIds.length} incomplete tool call(s)`,
    )
    const messages = balanced.messages as RequestMessage[]
    if (!Object.isFrozen(options)) {
      options.messages = messages
      return next()
    }

    // The SDK freezes loop requests and next() accepts no replacement input.
    // Short-circuit before admission and metering. Only the detached request
    // may reach those listeners, with its original session, signal and marker.
    Object.freeze(messages)
    const repaired = Object.freeze({ ...options, messages })
    if (isAgentLoopRequest(options)) markAgentLoopRequest(repaired)
    return this.stream(repaired)
  }, { global: true, prepend: true })
}
