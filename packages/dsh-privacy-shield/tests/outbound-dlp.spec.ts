import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { describe, expect, it, vi } from 'vitest'
import { defaultRules } from '../src/core/dlp-scanner.ts'
import type { PrivacyPolicy } from '../src/core/types.ts'
import { createOriginalSendGrants, installGlobalOutboundDlp, projectOutboundPrompt } from '../src/host/outbound-dlp.ts'
import { createOutboundPromptDlp } from '../src/prompt-privacy.ts'

const secret = 'sk-' + 'fixture'.repeat(4)
const sessionId = 'session-1' as NonNullable<GenerateOptions['sessionId']>
const request = (messages: unknown[], data = {}): GenerateOptions => ({
  provider: 'test', model: 'model', sessionId, messages, ...data,
}) as GenerateOptions

function fixture(mode: PrivacyPolicy['dlp']['mode'], decision = 'rejected', allowRestore = true) {
  type Stream = (input: GenerateOptions) => AsyncIterable<StreamChunk>
  let handler!: (this: { stream: Stream }, input: GenerateOptions, next: () => AsyncIterable<StreamChunk>) => AsyncIterable<StreamChunk>
  const record = vi.fn()
  const approve = vi.fn(async () => decision)
  const requests: GenerateOptions[] = []
  const runtime = {
    stream(input: GenerateOptions) {
      const adapter = async function* (): AsyncIterable<StreamChunk> {
        requests.push(input)
        const serialized = JSON.stringify(input.messages)
        const code = serialized.match(/\{\{DSH-SECRET-[a-f0-9]+\.\d+\}\}/u)?.[0] ?? 'no marker'
        yield { type: 'text-delta', index: 0, text: code.slice(0, 11) }
        yield { type: 'text-delta', index: 0, text: code.slice(11) }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: code } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
      return handler.call(runtime, input, adapter)
    },
  }
  const context = {
    desktopPrivacyShield: { getConfig: () => ({ dlp: { mode, rules: defaultRules, bypassForLoopbackModels: false } }), record },
    on: (event: string, listener: typeof handler) => {
      expect(event).toBe('llm/stream')
      handler = listener
    },
    get(name: string) {
      if (name === 'sessionController') return { resolveAgent: async () => ({ agent: { session: { id: sessionId } } }) }
      if (name === 'approval') return { request: approve }
    },
  }
  const grants = createOriginalSendGrants()
  installGlobalOutboundDlp(context as unknown as Context, grants, () => false, () => allowRestore)
  return { stream: runtime.stream, record, approve, requests, grants }
}

describe('global outbound prompt DLP', () => {
  it('protects direct ACP prompts and only returns the restoration decoder for reversible input', async () => {
    let mode: PrivacyPolicy['dlp']['mode'] = 'reversible-redact'
    const context = {
      desktopPrivacyShield: { getConfig: () => ({ dlp: { mode, rules: defaultRules } }), record: vi.fn() },
    } as unknown as Context
    const guard = createOutboundPromptDlp(context)
    const approve = vi.fn(async () => false)
    const protectedPrompt = await guard.protectAcpPrompt('example ' + secret, approve)
    expect(protectedPrompt?.text).not.toContain(secret)
    const marker = protectedPrompt!.text.slice('example '.length)
    const decoder = protectedPrompt!.decoder!
    expect(decoder.push(0, marker.slice(0, 14))).toBe('')
    expect(decoder.push(0, marker.slice(14))).toBe(secret)
    decoder.clear()
    expect(approve).not.toHaveBeenCalled()
    mode = 'warn-confirm'
    expect(await guard.protectAcpPrompt(secret, approve)).toBeUndefined()
    expect(await guard.protectAcpPrompt(secret, async () => true)).toEqual({ text: secret })
  })

  it('projects a frozen tool result before provider dispatch and restores split tokens only in visible response', async () => {
    const tool = { role: 'tool', content: Object.freeze([Object.freeze({ type: 'text', text: secret })]) }
    const input = Object.freeze(request(Object.freeze([Object.freeze(tool)]) as unknown as unknown[]))
    const f = fixture('reversible-redact')
    const output = await Array.fromAsync(f.stream(input))
    expect(f.requests).toHaveLength(1)
    expect(f.requests[0]).not.toBe(input)
    expect(JSON.stringify(f.requests[0])).not.toContain(secret)
    expect(JSON.stringify(input)).toContain(secret)
    expect(output.filter(result => result.type === 'text-delta').map(result => result.text).join('')).toBe(secret)
    expect(output.find(result => result.type === 'block-end')).toMatchObject({ block: { type: 'text', text: secret } })
    expect(JSON.stringify(f.record.mock.calls)).not.toContain(secret)
  })

  it('blocks denied model calls before reaching the provider and approves only the native positive choice', async () => {
    const input = request([{ role: 'tool', content: [{ type: 'text', text: secret }] }])
    const denied = fixture('warn-confirm')
    const chunks = await Array.fromAsync(denied.stream(input))
    expect(denied.requests).toHaveLength(0)
    expect(chunks).toMatchObject([{ reason: { kind: 'error', failure: { code: 'OUTBOUND_DLP' } } }])
    expect(JSON.stringify(denied.approve.mock.calls)).not.toContain(secret)
    const approved = fixture('warn-confirm', 'allowed-once')
    await Array.fromAsync(approved.stream(input))
    expect(approved.requests).toEqual([input])
  })

  it('continues a non-interactive model request with only a masked provider copy', async () => {
    const input = request([{ role: 'tool', content: [{ type: 'text', text: 'Status before ' + secret + ' and next step' }] }], { sessionId: undefined })
    const f = fixture('warn-confirm')
    const chunks = await Array.fromAsync(f.stream(input))
    expect(f.approve).not.toHaveBeenCalled()
    expect(f.requests).toHaveLength(1)
    expect(JSON.stringify(f.requests[0])).not.toContain(secret)
    expect(JSON.stringify(f.requests[0])).toContain(' and next step')
    expect(JSON.stringify(input)).toContain(secret)
    expect(JSON.stringify(chunks)).not.toContain(secret)
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(f.record.mock.calls.some(call => call.includes('outbound-background-redacted'))).toBe(true)
  })

  it('continues with a masked request when the SDK has no available approval answerer', async () => {
    const f = fixture('warn-confirm', 'unavailable')
    const chunks = await Array.fromAsync(f.stream(request([{ role: 'tool', content: [{ type: 'text', text: secret }] }])))
    expect(f.approve).toHaveBeenCalledTimes(1)
    expect(f.requests).toHaveLength(1)
    expect(JSON.stringify({ requests: f.requests, chunks })).not.toContain(secret)
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'stop' } })
  })

  it('continues without a privacy prompt when a tool returns code referencing an environment variable', async () => {
    const text = 'const token = process.env.FIXTURE_TOKEN;\ncontinueWith(token)'
    const input = request([{ role: 'tool', content: [{ type: 'text', text }] }])
    const f = fixture('warn-confirm')
    const chunks = await Array.fromAsync(f.stream(input))
    expect(f.approve).not.toHaveBeenCalled()
    expect(f.requests).toEqual([input])
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'stop' } })
  })

  it('keeps local secrets masked when the reply is delivered externally', async () => {
    const f = fixture('reversible-redact', 'rejected', false)
    const output = await Array.fromAsync(f.stream(request([{ role: 'tool', content: [{ type: 'text', text: secret }] }])))
    expect(f.requests).toHaveLength(1)
    expect(JSON.stringify(f.requests[0])).not.toContain(secret)
    expect(JSON.stringify(output)).not.toContain(secret)
    expect(output.filter(result => result.type === 'text-delta').map(result => result.text).join('')).toMatch(/^\{\{DSH-SECRET-/u)
  })

  it('uses a composer grant once for the bound model and direct user text only', async () => {
    const input = request([{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: secret }] }])
    const f = fixture('warn-confirm')
    f.grants.authorize(sessionId, 'test', 'model', createHash('sha256').update(secret).digest('hex'))
    await Array.fromAsync(f.stream({ ...input, model: 'another-model' }))
    expect(f.requests).toHaveLength(0)
    await Array.fromAsync(f.stream(input))
    await Array.fromAsync(f.stream(input))
    expect(f.requests).toEqual([input])
  })

  it.each(['weakpassword123456', 'process.env.FIXTURE_PASSWORD'])('sanitizes literal passwords in structured tool arguments', password => {
    const args = JSON.stringify({ password })
    const projected = projectOutboundPrompt(request([{ role: 'assistant', source: { kind: 'model' },
      content: [{ type: 'tool-call', name: 'fixture', arguments: args }] }]), defaultRules)
    expect(projected.needsApproval).toBe(true)
    expect(projected.unprojectable).toBe(false)
    const item = projected.request.messages[0]?.content[0]
    const output = item?.type === 'tool-call' && JSON.parse(item.arguments)
    expect(output.password).toMatch(/^\{\{DSH-SECRET-/u)
    expect(projected.replacements.size).toBe(1)
  })
})
