import { describe, expect, it } from 'vitest'
import { createMessage, createSystemMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import {
  estimateAssistantBlockTokens,
  estimateContentTokens,
  estimateHeaderTokens,
  estimateMessageTokens,
  estimateSystemMessageTokens,
  estimateTextBlockTokens,
  estimateToolCallBlockTokens,
  resolveEstimatorConfig,
} from '../src/estimator.ts'

const SPEC = resolveEstimatorConfig({})

// Only the estimator reads historical embedded results. SDK 0.4 writes tool messages.
type ModernBlock = Parameters<typeof estimateContentTokens>[0][number]
interface ArchivedResult {
  type: 'tool-result'
  toolCallId: string
  isError: boolean
  content: (ModernBlock | ArchivedResult)[]
}
type StoredBlock = ModernBlock | ArchivedResult | { type: 'mystery' } | { type: 'opaque'; payload: string }
const archive: { estimateContentTokens(blocks: readonly StoredBlock[], spec: typeof SPEC): number } = { estimateContentTokens }

describe('live-stats estimator', () => {
  it('rejects non-finite density and negative or fractional overheads', () => {
    expect(() => resolveEstimatorConfig({ charsPerToken: Number.NaN })).toThrow('charsPerToken')
    expect(() => resolveEstimatorConfig({ charsPerToken: Infinity })).toThrow('charsPerToken')
    expect(() => resolveEstimatorConfig({ blockOverhead: -1 })).toThrow('blockOverhead')
    expect(() => resolveEstimatorConfig({ roleOverhead: -2 })).toThrow('roleOverhead')
  })

  it('prices every block kind and message/header framing', () => {
    // Empty assistant block list carries no role overhead.
    expect(estimateAssistantBlockTokens([], SPEC)).toBe(0)
    // Text and reasoning share the character density plus block overhead.
    expect(estimateTextBlockTokens(4, SPEC)).toBe(5)
    expect(estimateContentTokens([{ type: 'reasoning', text: 'abcd' }], SPEC)).toBe(5)
    // Tool calls price name and arguments separately.
    expect(estimateToolCallBlockTokens(4, 8, SPEC)).toBe(7)
    expect(estimateContentTokens([
      { type: 'tool-call', id: ToolCallId('call_1'), name: 'tool', arguments: '{}' },
    ], SPEC)).toBe(6)
    // Tool results recurse into their content blocks plus framing.
    const stored: unknown = JSON.parse('{"type":"tool-result","toolCallId":"call_1","isError":false,"content":[{"type":"text","text":"ok"}]}')
    const legacy = z.strictObject({
      type: z.literal('tool-result'), toolCallId: z.string(), isError: z.boolean(),
      content: z.array(z.strictObject({ type: z.literal('text'), text: z.string() })),
    }).parse(stored)
    expect(archive.estimateContentTokens([legacy], SPEC)).toBe(9)
    expect(estimateMessageTokens(createToolResultMessage({
      callId: ToolCallId(legacy.toolCallId), content: legacy.content, isError: legacy.isError,
    }), SPEC)).toBe(9)
    // Unknown blocks fall back to JSON sizing.
    expect(archive.estimateContentTokens([{ type: 'mystery' }], SPEC)).toBe(9)
    // Message role framing applies on top of the content price.
    expect(estimateMessageTokens(createMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'ok' }],
      source: { kind: 'model', provider: 'mock', model: 'mock' },
    }), SPEC)).toBe(9)
    // User messages price the same way.
    expect(estimateMessageTokens(createUserMessage({
      content: [{ type: 'text', text: 'ok' }],
      source: { kind: 'user' },
    }), SPEC)).toBe(9)
  })

  it('bounds deep and cyclic tool-result nesting instead of overflowing', () => {
    // A deeply nested tool-result chain prices without exhausting the stack.
    let block: ModernBlock | ArchivedResult = { type: 'text', text: 'x' }
    for (let depth = 0; depth < 1_000; depth++) {
      block = { type: 'tool-result', toolCallId: 'c', isError: false, content: [block] }
    }
    expect(() => archive.estimateContentTokens([block], SPEC)).not.toThrow()
    const cycle: ArchivedResult = { type: 'tool-result', toolCallId: 'cycle', isError: false, content: [] }
    cycle.content.push(cycle)
    expect(archive.estimateContentTokens([cycle], SPEC)).toBe(129 * SPEC.blockOverhead)
  })

  it('caps untyped block pricing at a bounded serialized length', () => {
    // A short untyped block is priced from its full serialized length.
    expect(archive.estimateContentTokens([{ type: 'mystery' }], SPEC)).toBe(9)
    // An oversized untyped block is priced from the capped length instead of
    // the full structure, keeping both the estimate and the serialize cost
    // bounded no matter how large the block grows.
    const giant = { type: 'opaque', payload: 'x'.repeat(200_000) } as const
    const cappedAt = 4 + Math.ceil(4096 / SPEC.charsPerToken)
    expect(archive.estimateContentTokens([giant], SPEC)).toBe(cappedAt)
    // A block just under the cap is still priced fully (no discontinuity).
    const near = { type: 'opaque', payload: 'y'.repeat(4000) } as const
    const serializedLen = JSON.stringify(near).length
    if (serializedLen <= 4096) {
      expect(archive.estimateContentTokens([near], SPEC)).toBe(4 + Math.ceil(serializedLen / SPEC.charsPerToken))
    }
  })

  it('prices system surface messages and header tool schemas separately', () => {
    expect(estimateHeaderTokens(undefined, SPEC)).toBe(0)
    expect(estimateSystemMessageTokens(createSystemMessage('abcd'), SPEC)).toBe(5)
    expect(estimateHeaderTokens({
      config: { provider: 'mock', model: 'mock' },
      tools: [{ name: 'tool', description: 'd', parameters: {} }],
    }, SPEC)).toBe(17)
    expect(estimateHeaderTokens({
      config: { provider: 'mock', model: 'mock' },
      tools: [],
    }, SPEC)).toBe(0)
  })
})
