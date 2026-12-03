import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { createOutboundPromptDlp } from '../src/prompt-privacy.ts'
import { defaultRules } from '../src/core/dlp-scanner.ts'
import type { PrivacyPolicy } from '../src/core/types.ts'

describe('outbound text policy', () => {
  const secret = 'sk-' + 'fixture'.repeat(4)
  function fixture() {
    const dlp: PrivacyPolicy['dlp'] = { mode: 'warn-confirm', rules: { ...defaultRules }, bypassForLoopbackModels: true }
    let url = 'https://model.example.invalid'
    const record = vi.fn()
    const ctx = {
      desktopPrivacyShield: { getConfig: () => ({ dlp }), record },
      get(name: string) {
        if (name === 'settings') return { describe: () => [{ ns: 'fixture', value: { endpoint: { baseURL: url } } }] }
        if (name === 'llm') return { listConfigurableProviders: () => [{ provider: 'p', settingsNs: 'fixture', settingsPath: ['endpoint'] }] }
      },
    }
    const guard = createOutboundPromptDlp(ctx as unknown as Context)
    return { dlp, guard, record, endpoint: (value: string) => { url = value } }
  }
  const selection = { provider: 'p', model: 'm' }
  it('blocks flagged content anywhere and keeps raw text and findings out of records', () => {
    const f = fixture()
    for (let index = 0; index < 3; index++) {
      const parts = ['question', 'history', 'snapshot']
      parts[index] = secret
      expect(f.guard.prepare(selection, parts)).toBeUndefined()
    }
    expect(f.guard.prepare(selection, ['ordinary question'])).toEqual(['ordinary question'])
    f.dlp.mode = 'reversible-redact'
    const masked = f.guard.prepare(selection, ['here ' + secret, secret, 'untouched'])
    expect(masked).toEqual(['here {{REDACTED_SECRET_1}}', '{{REDACTED_SECRET_2}}', 'untouched'])
    expect(f.record).not.toHaveBeenCalled()
  })
  it('uses the live settings for the selected provider and obeys policy choices', () => {
    const f = fixture()
    f.endpoint('http://localhost:1234/v1')
    expect(f.guard.prepare(selection, [secret])).toEqual([secret])
    expect(f.guard.prepare({ provider: 'unknown', model: 'm' }, [secret])).toBeUndefined()
    f.dlp.bypassForLoopbackModels = false
    expect(f.guard.prepare(selection, [secret])).toBeUndefined()
    f.dlp.mode = 'off'
    expect(f.guard.prepare(selection, [secret])).toEqual([secret])
    f.dlp.mode = 'warn-confirm'; f.dlp.rules.apiKeys = false; f.dlp.rules.highEntropy = false
    expect(f.guard.prepare(selection, [secret])).toEqual([secret])
  })

  it('returns a non-restorable masked prompt for a previously approved unattended routine', () => {
    const f = fixture()
    const masked = f.guard.prepare(selection, ['Keep working ' + secret + ' tomorrow'], { unattended: true })
    expect(masked).toEqual(['Keep working {{REDACTED_SECRET_1}} tomorrow'])
    expect(f.guard.restore(masked!, masked![0]!)).toBe(masked![0])
    expect(f.record.mock.calls.some(call => call.includes('outbound-background-redacted'))).toBe(true)
  })
})
