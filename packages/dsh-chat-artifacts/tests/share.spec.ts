import { describe, expect, it, vi } from 'vitest'
import type { ChatSnapshot, SessionId } from '../src/client/sdk-adapter.ts'
import { shareTranscript, selectShareRows } from '../src/client/share-transcript.ts'
import { readShare } from '../src/client/share-reader.ts'
import { renderShare, type ShareFormat } from '../src/client/share-export.ts'
import { redactShareText } from '../src/core/share-text.ts'

const labels = { title: 'Conversation', timeline: 'Timeline', data: 'Data', row: (item: { kind: string }) => item.kind }
function snapshot(): ChatSnapshot {
  const location = { kind: 'step', turn: { turn: 1 } }
  const nodes = [
    { kind: 'user', data: { seq: 1, time: 1, messageId: 'u', content: [{ type: 'text', text: 'Run it' }, { type: 'image', path: 'private-image' }] } },
    { kind: 'context', data: { content: [{ type: 'text', text: 'system-secret' }] } },
    { kind: 'assistant-step', data: { finalNode: { seq: 7, time: 7, messageId: 'assistant' }, blocks: [
      { kind: 'reasoning', text: 'private-reasoning' }, { kind: 'text', text: '<script>alert(1)</script>\naccess_token=confidential' },
    ] } },
    { kind: 'tool-call', anchorSeq: 3, data: { root: { kind: 'tool-result', name: 'read', callTime: 3, time: 5, seq: 5,
      isError: true, error: { code: 'PERMISSION_DENIED' }, subCalls: [], args: 'private-args', content: ['private-output'] } } },
    { kind: 'user', visibility: 'hidden', data: { seq: 9, time: 9, content: [{ type: 'text', text: 'deleted-message' }] } },
  ].map(node => ({ location, visibility: 'visible', ...node }))
  return { nodes: { values: () => nodes }, timeline: { turns: new Map([[1, { start: { seq: 2, time: 2 },
    end: { seq: 8, time: 8, data: { reason: { kind: 'completed' } } } }]]) } } as unknown as ChatSnapshot
}

describe('local conversation export', () => {
  it('drops credentials, user directories, arbitrary absolute paths, attachment locations and auth headers', () => {
    const input = [
      'Authorization: Basic abcdef12345678', 'Proxy-Authorization: Bearer REFRESH-123',
      'password: |\n  block-value-1\n  block-value-2', '密码：private-value',
      'OPENAI_API_KEY="VERY PRIVATE KEY"', '{"password":"abc def","token":"secret123"}',
      'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJ4In0.signature', 'sk-privatekey0123456789abcdef',
      'C:\\Users\\Example User\\AppData\\Roaming\\DSH\\plugin.sqlite', '/home/Tom/.dsh/private/file.txt',
      'file:///tmp/secrets.png', '\\\\server\\share\\tool.txt', '/otherroot/file.txt', 'https://private.host/#secret-fragment',
      '-----BEGIN OPENSSH PRIVATE KEY-----\nkeymaterial\n-----END OPENSSH PRIVATE KEY-----',
    ]
    expect(redactShareText(input.join('\n'))).not.toMatch(/abcdef|REFRESH-123|VERY PRIVATE|abc def|secret123|eyJ|sk-private|Example User|Tom|plugin.sqlite|secrets.png|tool.txt|file.txt|private.host|secret-fragment|keymaterial|block-value|private-value/u)
  })

  it('selects final visible text and exports only the preview fields in every format', () => {
    const entries = shareTranscript(snapshot())
    expect(entries.map(entry => entry.row.kind)).toEqual(['user', 'started', 'toolStarted', 'toolRejected', 'assistant', 'completed'])
    expect(entries[3]?.row.durationMs).toBe(2)
    expect(selectShareRows(entries, 3, 7).map(row => row.kind)).toEqual(['toolStarted', 'toolRejected', 'assistant'])
    expect(shareTranscript(snapshot(), 'assistant').map(item => item.row.kind)).toEqual(['assistant'])
    for (const format of ['markdown', 'json', 'html', 'portable'] satisfies ShareFormat[]) {
      const file = renderShare(entries.map(entry => entry.row), format, labels)
      expect(file.content).not.toMatch(/system-secret|private-|deleted-message|confidential|messageId/u)
      if (format === 'portable' || format === 'html') {
        expect(file.content).toContain('Content-Security-Policy')
        expect(file.content).not.toContain('<script>')
        expect(file.content).toContain('&lt;script&gt;')
      }
      if (format === 'portable') expect(file.content).toContain('dsh-visible-conversation')
      if (format === 'json') expect(JSON.parse(file.content).events).toHaveLength(entries.length)
    }
  })

  it('prevents incomplete whole-session exports and stops reading on cancellation', async () => {
    const id = 'session' as SessionId
    const window = { entries: [] }
    const loadOlder = vi.fn(async () => {})
    const binding = { session: { getSnapshot: () => ({ hasMore: true, historyLoadStatus: 'idle', openState: 'open' }), loadOlder }, eventSource: { getSnapshot: () => window } }
    const ctx = { binding: () => binding, snapshot, checkpoints: () => undefined }
    await expect(readShare(ctx, id, 'assistant', true, new AbortController().signal)).rejects.toThrow('history')
    expect(loadOlder).toHaveBeenCalledOnce()
    await expect(readShare(ctx, id, 'assistant', true, AbortSignal.abort())).rejects.toThrow()
    expect(loadOlder).toHaveBeenCalledOnce()
    expect((await readShare(ctx, id, 'assistant', false, new AbortController().signal)).rows).toHaveLength(1)
    expect(loadOlder).toHaveBeenCalledOnce()
  })
})
