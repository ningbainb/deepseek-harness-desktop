import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AntigravityAcpStore } from '../src/client/acpStore.ts'
import { apply } from '../src/client/SettingsCard.tsx'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({ MarkdownText: () => null, UserMessageBubble: () => null }))

describe('Antigravity interactive ACP store and plugin registration', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('starts a distinct ACP conversation when the native chat changes in the same workspace', async () => {
    const store = new AntigravityAcpStore()
    const requests: Array<{ url: string; sessionId?: string }> = []
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      requests.push({ url, sessionId: body.dshSessionId ?? body.sessionId })
      if (url.endsWith('/start')) return Response.json({ session: {
        sessionId: body.dshSessionId, acpSessionId: body.dshSessionId, cwd: body.cwd, currentModelId: body.modelId,
      } })
      if (url.endsWith('/prompt')) return new Response('data: {"type":"message_delta","text":"First chat"}\n\n')
      return Response.json({})
    }) as typeof fetch

    await store.openWithModel('gemini-test', 'D:\\work', 'chat-one')
    await store.sendPrompt('First chat')
    const previousId = store.getSnapshot().dshSessionId
    await store.openWithModel('gemini-test', 'D:\\work', 'chat-two')

    expect(store.getSnapshot()).toMatchObject({ conversationId: 'chat-two', messages: [] })
    expect(store.getSnapshot().dshSessionId).not.toBe(previousId)
    expect(requests.find(request => request.url.endsWith('/close'))?.sessionId).toBe(previousId)
  })

  it('reopens the same Gemini conversation during connection and generation', async () => {
    const store = new AntigravityAcpStore()
    const start = Promise.withResolvers<Response>()
    const prompt = Promise.withResolvers<Response>()
    const fetchMock = vi.fn((url: string) => url.endsWith('/start') ? start.promise : prompt.promise)
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const cwd = 'D:\\work'
    const connecting = store.openWithModel('gemini-test', cwd)
    const sessionId = store.getSnapshot().dshSessionId
    store.closeToNormalChat()
    await store.openWithModel('gemini-test', cwd)
    expect(store.getSnapshot()).toMatchObject({ active: true, starting: true, dshSessionId: sessionId })
    start.resolve(Response.json({ session: { sessionId, acpSessionId: 'acp-mock', cwd, currentModelId: 'gemini-test' } }))
    await connecting

    const generating = store.sendPrompt('Keep the pending turn')
    store.closeToNormalChat()
    await store.openWithModel('gemini-test', cwd)
    expect(store.getSnapshot()).toMatchObject({ active: true, busy: true, dshSessionId: sessionId })
    prompt.resolve(new Response('data: {"type":"message_delta","text":"Still here"}\n\n'))
    await generating
    expect(store.getSnapshot().messages[1]).toMatchObject({ text: 'Still here', streaming: false })
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/dsh-acp/session/start', '/api/dsh-acp/session/prompt'])
  })

  function servePrompt(response: Response, onPrompt = () => {}) {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/start')) {
        const body = JSON.parse(String(init?.body))
        return Response.json({ session: { sessionId: body.dshSessionId, acpSessionId: 'fixture', cwd: body.cwd } })
      }
      if (url.endsWith('/prompt')) {
        onPrompt()
        return response
      }
      return Response.json({})
    }) as typeof fetch
  }

  it('applies complete multiline SSE events across CRLF and UTF-8 chunk boundaries', async () => {
    const store = new AntigravityAcpStore()
    const encoder = new TextEncoder()
    const text = ': ready\r\ndata: null\r\n\r\ndata: {"type":"message_delta",\r\ndata: "text":"中文"}\r\n\r\n'
      + 'data: {"type":"message_delta","text":"partial"}\n'
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      for (const byte of encoder.encode(text)) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    } })
    servePrompt(new Response(body))
    await store.openWithModel('gemini-test', 'D:\\work')
    await store.sendPrompt('Continue')

    expect(store.getSnapshot().messages[1]).toMatchObject({ text: '中文', streaming: false })
    expect(store.getSnapshot().messages[1].error).toBeUndefined()
    expect(body.locked).toBe(false)
  })

  it('cancels an ACP body read when the transport ignores the fetch abort signal', async () => {
    const store = new AntigravityAcpStore()
    const requestStarted = Promise.withResolvers<void>()
    const readerWaiting = Promise.withResolvers<void>()
    const cancelled = vi.fn(() => new Promise<void>(() => {}))
    let stream: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({
      start(controller) { stream = controller },
      pull() { readerWaiting.resolve() },
      cancel: cancelled,
    }, { highWaterMark: 0 })
    servePrompt(new Response(body), () => requestStarted.resolve())
    await store.openWithModel('gemini-test', 'D:\\work')
    const sending = store.sendPrompt('Cancel this')
    await requestStarted.promise
    await readerWaiting.promise
    store.cancelTurn()
    const completed = await Promise.race([sending.then(() => true), new Promise<boolean>(resolve => setImmediate(() => resolve(false)))])
    if (!completed) stream!.close()
    await sending

    expect(completed).toBe(true)
    expect(cancelled).toHaveBeenCalledTimes(1)
    expect(body.locked).toBe(false)
  })

  it('delivers a large native ACP diff and the message after it', async () => {
    const store = new AntigravityAcpStore()
    const diff = { path: 'large.txt', oldText: 'a'.repeat(4 * 1024 * 1024), newText: 'b'.repeat(4 * 1024 * 1024) }
    const frames = [
      { type: 'tool_call', toolCallId: 'edit' },
      { type: 'tool_call_update', toolCallId: 'edit', content: [{ type: 'diff', ...diff }], diff },
      { type: 'message_delta', text: 'Edit complete' },
    ]
    servePrompt(new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('')))
    await store.openWithModel('gemini-test', 'D:\\work')
    await store.sendPrompt('Edit the file')

    const reply = store.getSnapshot().messages[1]
    expect(reply.text).toBe('Edit complete')
    expect(reply.toolCalls?.[0]?.diff?.newText?.length).toBe(diff.newText.length)
    expect(reply.error).toBeUndefined()
  })

  it('never posts a cancelled prompt whose native interaction proof is still pending', async () => {
    const store = new AntigravityAcpStore(false)
    const proof = Promise.withResolvers<string>()
    const proofStarted = Promise.withResolvers<void>()
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'dshDesktop')
    Object.defineProperty(globalThis, 'dshDesktop', { configurable: true, value: {
      createAcpInteractionProof(operation: string) {
        if (operation !== 'prompt') return Promise.resolve('start-proof')
        proofStarted.resolve()
        return proof.promise
      },
    } })
    const onPrompt = vi.fn()
    servePrompt(new Response('data: {"type":"message_delta","text":"late"}\n\n'), onPrompt)
    try {
      await store.openWithModel('gemini-test', 'D:\\work')
      const sending = store.sendPrompt('Cancel before sending')
      await proofStarted.promise
      store.cancelTurn()
      proof.resolve('prompt-proof')
      await sending

      expect(onPrompt).not.toHaveBeenCalled()
      expect(store.getSnapshot()).toMatchObject({ busy: false })
      expect(store.getSnapshot().messages[1]).toMatchObject({ text: '', streaming: false })
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'dshDesktop', descriptor)
      else Reflect.deleteProperty(globalThis, 'dshDesktop')
    }
  })

  it('admits the next prompt only after the Host accepts the session-scoped stop', async () => {
    const store = new AntigravityAcpStore(false)
    const cancelled = Promise.withResolvers<Response>()
    const oldReply = Promise.withResolvers<Response>()
    const oldPrompt = Promise.withResolvers<void>()
    const prompts: string[] = []
    const stops: string[] = []
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body))
      if (url.endsWith('/start')) return Response.json({ session: {
        sessionId: request.dshSessionId, acpSessionId: 'fixture', cwd: request.cwd,
      } })
      if (url.endsWith('/cancel')) {
        stops.push(request.sessionId)
        return cancelled.promise
      }
      if (url.endsWith('/prompt')) {
        prompts.push(request.text)
        if (prompts.length === 1) {
          oldPrompt.resolve()
          return oldReply.promise
        }
        return new Response('data: {"type":"message_delta","text":"next reply"}\n\n')
      }
      return Response.json({})
    }) as typeof fetch
    await store.openWithModel('gemini-test', 'D:\\work')
    const sending = store.sendPrompt('old prompt')
    await oldPrompt.promise
    store.cancelTurn()
    store.cancelTurn()
    await store.sendPrompt('too soon')
    expect(prompts).toEqual(['old prompt'])
    expect(stops).toEqual([store.getSnapshot().dshSessionId])

    cancelled.resolve(Response.json({ cancelled: true }))
    await new Promise<void>(resolve => setImmediate(resolve))
    await store.sendPrompt('next prompt')
    oldReply.resolve(new Response('data: {"type":"message_delta","text":"late reply"}\n\n'))
    await sending

    expect(prompts).toEqual(['old prompt', 'next prompt'])
    expect(store.getSnapshot().messages.map(message => message.text)).toEqual(['old prompt', '', 'next prompt', 'next reply'])
  })

  it('clears a stopped turn permission and rejects its callback before the Host replies', async () => {
    const store = new AntigravityAcpStore(false)
    const stop = Promise.withResolvers<Response>()
    const permissionSeen = Promise.withResolvers<string>()
    const approval = vi.fn()
    const unsub = store.subscribe(() => {
      const assistant = store.getSnapshot().messages[1]
      if (assistant?.pendingPermission) permissionSeen.resolve(assistant.id)
    })
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/start')) {
        const request = JSON.parse(String(init?.body))
        return Response.json({ session: { sessionId: request.dshSessionId, acpSessionId: 'fixture', cwd: request.cwd } })
      }
      if (url.endsWith('/prompt')) return new Response(new ReadableStream<Uint8Array>({ start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"permission_request","permissionId":"old-permission","options":[]}\n\n'))
      } }))
      if (url.endsWith('/cancel')) return stop.promise
      if (url.endsWith('/permission')) approval()
      return Response.json({})
    }) as typeof fetch

    try {
      await store.openWithModel('gemini-test', 'D:\\work')
      const sending = store.sendPrompt('stop before approving')
      const assistantId = await permissionSeen.promise
      store.cancelTurn()
      const waitingForStop = store.getSnapshot()
      await store.resolvePermission(assistantId, 'old-permission', 'allow')
      stop.resolve(Response.json({ cancelled: true }))
      await sending

      expect(waitingForStop.busy).toBe(true)
      expect(waitingForStop.messages[1].pendingPermission).toBeUndefined()
      expect(approval).not.toHaveBeenCalled()
    } finally { unsub() }
  })

  it('keeps a failed stop retryable without sending the next prompt too early', async () => {
    const store = new AntigravityAcpStore(false)
    const promptStarted = Promise.withResolvers<void>()
    const oldReply = Promise.withResolvers<Response>()
    let stops = 0
    let prompts = 0
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body))
      if (url.endsWith('/start')) return Response.json({ session: {
        sessionId: request.dshSessionId, acpSessionId: 'fixture', cwd: request.cwd,
      } })
      if (url.endsWith('/prompt')) {
        prompts++
        if (prompts === 1) {
          promptStarted.resolve()
          return oldReply.promise
        }
        return new Response('data: {"type":"message_delta","text":"ready"}\n\n')
      }
      if (url.endsWith('/cancel')) {
        stops++
        return stops === 1 ? Response.json({ error: 'Runtime unavailable' }, { status: 503 }) : Response.json({ cancelled: true })
      }
      return Response.json({})
    }) as typeof fetch
    await store.openWithModel('gemini-test', 'D:\\work')
    const sending = store.sendPrompt('old prompt')
    await promptStarted.promise
    store.cancelTurn()
    await new Promise<void>(resolve => setImmediate(resolve))
    const failed = store.getSnapshot()
    await store.sendPrompt('too soon')
    const promptsBeforeRetry = prompts
    store.cancelTurn()
    await new Promise<void>(resolve => setImmediate(resolve))
    await store.sendPrompt('new prompt')
    oldReply.resolve(new Response())
    await sending

    expect(failed).toMatchObject({ busy: true, error: 'Runtime unavailable' })
    expect(promptsBeforeRetry).toBe(1)
    expect(stops).toBe(2)
    expect(prompts).toBe(2)
    expect(store.getSnapshot()).toMatchObject({ busy: false, error: undefined })
  })

  it('keeps the new conversation busy when the discarded fetch finally responds', async () => {
    const store = new AntigravityAcpStore(false)
    const oldResponse = Promise.withResolvers<Response>()
    const oldPrompt = Promise.withResolvers<void>()
    const newResponse = Promise.withResolvers<Response>()
    const newPrompt = Promise.withResolvers<void>()
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body))
      if (url.endsWith('/start')) return Response.json({ session: {
        sessionId: request.dshSessionId, acpSessionId: request.dshSessionId, cwd: request.cwd,
      } })
      if (url.endsWith('/prompt')) {
        if (request.text === 'old turn') {
          oldPrompt.resolve()
          return oldResponse.promise
        }
        newPrompt.resolve()
        return newResponse.promise
      }
      return Response.json({})
    }) as typeof fetch
    await store.openWithModel('gemini-test', 'D:\\work')
    const oldTurn = store.sendPrompt('old turn')
    await oldPrompt.promise
    await store.newConversation()
    const newTurn = store.sendPrompt('new turn')
    await newPrompt.promise
    oldResponse.resolve(new Response('data: {"type":"message_delta","text":"old reply"}\n\n'))
    await oldTurn
    const busyAfterOldReply = store.getSnapshot().busy
    newResponse.resolve(new Response('data: {"type":"message_delta","text":"new reply"}\n\n'))
    await newTurn

    expect(busyAfterOldReply).toBe(true)
    expect(store.getSnapshot().messages.map(message => message.text)).toEqual(['new turn', 'new reply'])
  })

  it('ignores a late configuration response from a previously selected conversation', async () => {
    const store = new AntigravityAcpStore(false)
    const config = Promise.withResolvers<Response>()
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body))
      if (url.endsWith('/start')) return Response.json({ session: {
        sessionId: request.dshSessionId, acpSessionId: request.dshSessionId, cwd: request.cwd,
        configOptions: [{ id: 'model', category: 'model', currentValue: request.conversationId }],
      } })
      if (url.endsWith('/config')) return config.promise
      return Response.json({})
    }) as typeof fetch

    await store.openWithModel('first', 'D:\\work', 'chat-one')
    const changing = store.setConfigOption('model', 'old-model')
    await store.openWithModel('second', 'D:\\work', 'chat-two')
    config.resolve(Response.json({ configOptions: [{ id: 'model', category: 'model', currentValue: 'old-model' }] }))
    await changing

    expect(store.getSnapshot()).toMatchObject({ conversationId: 'chat-two', selectedModelId: 'second' })
    expect(store.getSnapshot().configOptions[0].currentValue).toBe('chat-two')
  })

  it('starts a fresh session without inheriting a discarded startup promise', async () => {
    const store = new AntigravityAcpStore(false)
    const oldStart = Promise.withResolvers<Response>()
    const oldRequested = Promise.withResolvers<void>()
    const requestedIds: string[] = []
    const closedIds: string[] = []
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body))
      if (url.endsWith('/start')) {
        requestedIds.push(request.dshSessionId)
        if (requestedIds.length === 1) {
          oldRequested.resolve()
          return oldStart.promise
        }
        return Response.json({ session: { sessionId: request.dshSessionId, acpSessionId: 'fresh', cwd: request.cwd } })
      }
      if (url.endsWith('/close')) closedIds.push(request.sessionId)
      return Response.json({})
    }) as typeof fetch

    const connecting = store.openWithModel('gemini-test', 'D:\\work')
    await oldRequested.promise
    await store.newConversation()
    const [oldId, newId] = requestedIds
    oldStart.resolve(Response.json({ session: { sessionId: oldId, acpSessionId: 'old', cwd: 'D:\\work' } }))
    await connecting

    expect(requestedIds).toHaveLength(2)
    expect(newId).not.toBe(oldId)
    expect(closedIds).toContain(oldId)
    expect(closedIds).not.toContain(newId)
    expect(store.getSnapshot()).toMatchObject({ acpSessionId: 'fresh', dshSessionId: newId, starting: false })
  })

  it('refreshes diagnostic, opens session, switches model, streams split SSE chunks, and resolves permissions', async () => {
    const store = new AntigravityAcpStore()
    const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = []
    const encoder = new TextEncoder()
    let finishPrompt!: () => void

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined
      calls.push({ url, method, body })

      if (url === '/api/dsh-antigravity-cli') {
        return new Response(JSON.stringify({
          state: 'ready',
          path: 'C:\\agy\\agy.exe',
          authMode: 'oauth-personal',
          harnessLlmAllowed: false,
          models: [
            { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
            { id: 'gemini-3.8-flash-low', name: 'Gemini 3.8 Flash (Low)' },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url === '/api/dsh-acp/session/start') {
        return new Response(JSON.stringify({
          session: {
            sessionId: body?.dshSessionId,
            acpSessionId: 'acp-live-1',
            agentId: 'antigravity',
            cwd: body?.cwd ?? 'D:\\work',
            currentModelId: body?.modelId ?? 'gemini-4-neon-high',
            availableModels: [
              { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
              { id: 'gemini-3.8-flash-low', name: 'Gemini 3.8 Flash (Low)' },
            ],
            configOptions: [
              { id: 'thought_level', name: 'Thought Level', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
            ],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url === '/api/dsh-acp/session/model') {
        return new Response(JSON.stringify({ ok: true, modelId: body?.modelId }), { status: 200 })
      }
      if (url === '/api/dsh-acp/session/permission') {
        return new Response(JSON.stringify({ resolved: true }), { status: 200 })
      }
      if (url === '/api/dsh-acp/session/close') {
        return new Response(JSON.stringify({ closed: true }), { status: 200 })
      }
      if (url === '/api/dsh-acp/session/prompt') {
        const chunks = [
          'data: {"type":"thought_delta","text":"thinking "}\n\n',
          'data: {"type":"permission_request","permissionId":"perm-1","title":"Read note.txt","options":[{"optionId":"allow","name":"Allow"}]}\n\n',
          'data: {"type":"message_',
          'delta","text":"Hello from Gemini"}\n\ndata: {"type":"turn_finished","stopReason":"end_turn"}\n\n',
        ]
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const chunk of chunks.slice(0, 2)) controller.enqueue(encoder.encode(chunk))
            finishPrompt = () => {
              for (const chunk of chunks.slice(2)) controller.enqueue(encoder.encode(chunk))
              controller.close()
            }
          },
        })
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    const diag = await store.refreshDiagnostic()
    expect(diag?.state).toBe('ready')
    expect(store.getSnapshot().availableModels.map(m => m.id)).toEqual(['gemini-4-neon-high', 'gemini-3.8-flash-low'])

    await store.openWithModel('gemini-3.8-flash-low', 'D:\\work')
    expect(store.getSnapshot().active).toBe(true)
    expect(store.getSnapshot().acpSessionId).toBe('acp-live-1')
    expect(store.getSnapshot().selectedModelId).toBe('gemini-3.8-flash-low')

    store.closeToNormalChat()
    expect(store.getSnapshot().active).toBe(false)
    await store.openWithModel('gemini-4-neon-high', 'D:\\work')
    expect(store.getSnapshot().active).toBe(true)
    expect(calls.some(c => c.url === '/api/dsh-acp/session/model' && c.body?.modelId === 'gemini-4-neon-high')).toBe(true)

    await store.switchModel('gemini-3.8-flash-low')
    expect(store.getSnapshot().selectedModelId).toBe('gemini-3.8-flash-low')
    expect(calls.some(c => c.url === '/api/dsh-acp/session/model' && c.body?.modelId === 'gemini-3.8-flash-low')).toBe(true)

    const permissionSeen = Promise.withResolvers<string>()
    const unsubscribe = store.subscribe(() => {
      const assistant = store.getSnapshot().messages[1]
      if (assistant?.pendingPermission?.permissionId === 'perm-1') permissionSeen.resolve(assistant.id)
    })
    const sending = store.sendPrompt('hi gemini')
    await store.resolvePermission(await permissionSeen.promise, 'perm-1', 'allow')
    unsubscribe()
    expect(calls.some(c => c.url === '/api/dsh-acp/session/permission' && c.body?.permissionId === 'perm-1')).toBe(true)
    finishPrompt()
    await sending
    const msgs = store.getSnapshot().messages
    expect(msgs).toHaveLength(2)
    expect(msgs[1]).toMatchObject({
      role: 'assistant',
      thoughts: 'thinking ',
      text: 'Hello from Gemini',
      streaming: false,
    })

    store.closeToNormalChat()
    expect(store.getSnapshot().active).toBe(false)
    expect(store.getSnapshot().messages).toHaveLength(2)

    await store.newConversation()
    expect(store.getSnapshot().messages).toEqual([])
    expect(calls.some(c => c.url === '/api/dsh-acp/session/close')).toBe(true)
  })

  it('opens the native /acp action only for the invoking conversation and disposes its binding', () => {
    type Session = { sessionId: string }
    type Command = { name: string; label(): string; available(session: Session): boolean; ui: { kind: string; run(session: Session): void } }
    type Bind = (id: string) => { registerWorkbench(open: () => void): () => void }
    const commands: Command[] = []
    const injectedSlots: string[] = []
    const registeredSlots: string[] = []
    let bind!: Bind
    const registeredTabs: unknown[] = []
    const slots = {
      inject: (slot: string, fn: () => unknown) => { injectedSlots.push(slot); fn(); return () => {} },
      register: (opts: { name: string; inject?: Bind }) => {
        registeredSlots.push(opts.name)
        if (opts.name === 'conversation.input.right') bind = opts.inject!
        return () => {}
      },
    }
    const fakeCtx = {
      effect: (fn: () => unknown) => fn(),
      locale: { register: vi.fn(), bind: () => (key: string) => key },
      configForms: { get: () => ({}) },
      inject: (deps: string[], fn: (scope: unknown) => void) => {
        if (deps[0] === 'commandUi') {
          fn({ effect: (effect: () => unknown) => effect(), get: (name: string) => {
            expect(name).toBe('commandUi')
            return { register: (command: Command) => { commands.push(command); return () => {} } }
          } })
        } else {
          expect(deps).toEqual(['slots', 'sidebarRightTabs'])
          fn({
            effect: (effect: () => unknown) => effect(),
            slots,
            sidebarRightTabs: { register: (def: unknown) => { registeredTabs.push(def); return () => {} } },
          })
        }
      },
      slots,
    }
    apply(fakeCtx as never)
    expect(injectedSlots).toEqual([
      'sidebar.right.pane.tab',
      'web-ui.plugin.item',
      'conversation.hero.frame',
      'conversation.input.model.options',
      'conversation.input.model.pane',
      'model-preferences.menu.options',
      'model-preferences.menu.pane',
      'conversation.input.right',
    ])
    expect(registeredSlots).toEqual(injectedSlots)
    expect(registeredTabs).toHaveLength(1)
    expect(commands).toHaveLength(1)
    const [command] = commands
    expect([command.name, command.label(), command.ui.kind]).toEqual(['acp', 'engines', 'action'])
    const a = { sessionId: 'a' }
    const b = { sessionId: 'b' }
    const openA = vi.fn(), openB = vi.fn()
    expect(command.available(a)).toBe(false)
    const unbindA = bind('a').registerWorkbench(openA)
    bind('b').registerWorkbench(openB)
    expect(command.available(a)).toBe(true)
    command.ui.run(a)
    expect(openA).toHaveBeenCalledTimes(1)
    expect(openB).not.toHaveBeenCalled()
    unbindA()
    expect(command.available(a)).toBe(false)
    expect(command.available(b)).toBe(true)
    command.ui.run(a)
    expect(openA).toHaveBeenCalledTimes(1)
  })

  it('requests separate Desktop interaction proofs for the exact start and prompt body', async () => {
    const store = new AntigravityAcpStore(false)
    const createAcpInteractionProof = vi.fn(async (operation: string, _raw: string) => 'proof-' + operation)
    vi.stubGlobal('dshDesktop', { createAcpInteractionProof })
    const requested: Array<{ url: string; body: string; proof: string | null }> = []
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const body = String(init?.body)
      requested.push({ url, body, proof: new Headers(init?.headers).get('x-dsh-acp-interaction') })
      if (url.endsWith('/start')) return Response.json({ session: {
        sessionId: JSON.parse(body).dshSessionId, acpSessionId: 'acp-mock',
        cwd: JSON.parse(body).cwd, currentModelId: 'gemini-test',
      } })
      return new Response('data: {"type":"turn_finished","stopReason":"end_turn"}\n\n')
    }) as typeof fetch
    try {
      await store.openWithModel('gemini-test', 'D:\\work')
      await store.sendPrompt('你好')
      expect(createAcpInteractionProof.mock.calls).toEqual([
        ['start', requested[0].body], ['prompt', requested[1].body],
      ])
      expect(requested.map(({ url, proof }) => [url, proof])).toEqual([
        ['/api/dsh-acp/session/start', 'proof-start'],
        ['/api/dsh-acp/session/prompt', 'proof-prompt'],
      ])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
