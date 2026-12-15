import { Context } from '@deepseek-ai/cordis'
import { ToolStep } from '../src/ningbaiuse-registry.ts'
import { expect, it, vi } from 'vitest'
import { installVisualPreview } from '../src/ningbaiuse-visual.ts'

const browser = 'mcp__playwright-mcp__browser_take_screenshot'
const computer = 'cua_driver_native__get_window_state'
const picture = { type: 'image', attachment: { attachmentId: 'fixture', mediaType: 'image/png', width: 1500, height: 960, bytes: 200_000 } }
const compact = { attachmentId: 'thumbnail', mediaType: 'image/webp', width: 640, height: 409, bytes: 10_722 }
const accept = { kind: 'accept' }

function fixture() {
  const ctx = new Context()
  const agent = { session: {}, model: { current: () => ({ provider: 'test', model: 'test' }) } }
  const signal = new AbortController().signal
  const defs = [
    { name: browser, parameters: { properties: { type: { enum: ['png', 'jpeg'] }, fullPage: {}, scale: { enum: ['css', 'device'] } } } },
    { name: computer, parameters: { required: ['pid', 'window_id'], properties: { pid: {}, window_id: {}, max_dimension: {}, include_screenshot: {}, include_accessibility_tree: {} } } },
  ]
  const include = vi.fn()
  const checkGuards = vi.fn<() => string | undefined>(() => undefined)
  const readImageRequest = vi.fn(async () => ({ data: new Uint8Array(4), mediaType: 'image/webp', width: 640, height: 409, bytes: 4 }))
  const saveImage = vi.fn(async () => compact)
  const resolveModelInfo = vi.fn(async () => ({ inputModalities: ['text', 'image'] }))
  const getAll = (owner: unknown) => owner === agent ? defs : []
  Object.assign(ctx, { tools: { include, checkGuards, getAll }, attachments: { readImageRequest, saveImage }, llm: { resolveModelInfo } })
  ctx.provide('agents' as never, { list: () => [agent] } as never)
  installVisualPreview(ctx)
  const [registry] = include.mock.calls[0]!
  const tool = registry.get('ningbaiuse_preview')
  const user = (text: string, kind = 'user') => ctx.emit(ctx, 'session/event', agent.session as never,
    { type: 'user/message', data: { source: { kind }, content: [{ type: 'text', text }] } } as never)
  const visible = async () => { await Promise.resolve(); return !!registry.get('ningbaiuse_preview', agent) }
  const make = (name = browser, args: object = {}) => ({
    name, agent, signal, arguments: args, token: Symbol(), toolStep: ToolStep.capture(ctx.tools, agent as never),
  })
  const run = async (call: ReturnType<typeof make>) => ctx.waterfall(ctx, 'tools/execute', call as never, async () => ({}) as never)
  const post = (call: ReturnType<typeof make>, content: unknown[] = [picture], decision: object = accept, isError = false) =>
    ctx.waterfall(ctx, 'tools/post-execute', call as never, { content, isError } as never, async () => decision as never) as Promise<any>
  return { ctx, agent, signal, tool, user, visible, make, run, post, saveImage, readImageRequest, resolveModelInfo, checkGuards, defs }
}

it('adds no thumbnail tool or model lookup to ordinary turns, plugin messages, and text-only routes', async () => {
  const f = fixture()
  f.user('Click Save')
  expect(await f.visible()).toBe(false)
  f.user('Visual preview', 'plugin')
  expect(await f.visible()).toBe(false)
  for (const refusal of ['不要截图预览', 'do not use visual preview', 'skip screenshot preview']) {
    f.user(refusal)
    expect(await f.visible()).toBe(false)
    await expect(f.tool.execute({ surface: 'browser' }, f.make())).rejects.toThrow(/current turn/)
  }
  expect(f.resolveModelInfo).not.toHaveBeenCalled()
  f.resolveModelInfo.mockResolvedValueOnce({ inputModalities: ['text'] })
  f.user('给当前窗口做个视觉预览')
  expect(await f.visible()).toBe(false)
  await expect(f.tool.execute({ surface: 'browser' }, f.make())).rejects.toThrow(/image-capable/)
  f.ctx.emit('llm/models-updated', 'test')
  expect(await f.visible()).toBe(true)
})

it('uses a current browser viewport or an explicitly addressed Windows window', async () => {
  const f = fixture()
  f.user('Visual preview')
  expect(await f.visible()).toBe(true)
  const call = f.make()
  expect(await f.tool.execute({ surface: 'browser' }, call)).toContain('"fullPage":false')
  expect(await f.tool.execute({ surface: 'computer', pid: 12, window_id: 51 }, call)).toContain('"max_dimension":640')
  await expect(f.tool.execute({ surface: 'computer', pid: 12 }, call)).rejects.toThrow(/window_id/i)
  for (const [pid, window_id] of [[0, 51], [12, -1]]) {
    await expect(f.tool.execute({ surface: 'computer', pid, window_id }, call)).rejects.toThrow(/window_id/i)
    const invalid = f.make(computer, { pid, window_id, include_screenshot: true })
    await f.run(invalid)
    expect(await f.post(invalid)).toBe(accept)
  }
  f.defs[1]!.parameters.properties.max_dimension = undefined as never
  await expect(f.tool.execute({ surface: 'computer', pid: 12, window_id: 51 }, call)).rejects.toThrow(/available/i)
})

it('keeps a pending lookup private until claim and ignores stale image support after revocation', async () => {
  const f = fixture()
  const preview = { agent: f.agent, message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Visual preview' }] } }
  f.ctx.emit(f.ctx, 'agent/inbox/inserted', preview as never)
  expect(await f.visible()).toBe(false)
  f.ctx.emit(f.ctx, 'agent/inbox/claimed', preview as never)
  expect(await f.visible()).toBe(true)
  await expect(f.tool.execute({ surface: 'browser' }, f.make())).rejects.toThrow(/current turn/)
  f.user('Visual preview')
  const stale = f.make()
  f.defs[0] = { ...f.defs[0]! }
  await expect(f.tool.execute({ surface: 'browser' }, stale)).rejects.toThrow(/available/)
  let finish!: (info: { inputModalities: string[] }) => void
  f.resolveModelInfo.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  f.ctx.emit('llm/adapters-updated')
  expect(await f.visible()).toBe(false)
  f.ctx.emit(f.ctx, 'session/event', f.agent.session as never, { type: 'permission/preset' } as never)
  finish({ inputModalities: ['image'] })
  expect(await f.visible()).toBe(false)
  await expect(f.tool.execute({ surface: 'browser' }, f.make())).rejects.toThrow(/current turn/)
})

it('reuses only confirmed image support across turns and withdraws it on a model switch', async () => {
  const f = fixture()
  const claim = () => f.ctx.emit(f.ctx, 'agent/inbox/claimed', {
    agent: f.agent, message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Visual preview' }] },
  } as never)
  f.user('Visual preview')
  expect(await f.visible()).toBe(true)
  f.ctx.emit(f.ctx, 'session/event', f.agent.session as never, { type: 'turn/end' } as never)
  expect(await f.visible()).toBe(false)
  claim()
  expect(await f.visible()).toBe(true)
  expect(f.resolveModelInfo).toHaveBeenCalledOnce()
  await expect(f.tool.execute({ surface: 'browser' }, f.make())).rejects.toThrow(/current turn/)
  f.user('Visual preview')
  const shot = f.make()
  await f.run(shot)
  const next = { provider: 'test', model: 'text-only' }
  f.agent.model.current = () => next
  f.resolveModelInfo.mockResolvedValueOnce({ inputModalities: ['text'] })
  f.ctx.emit(f.ctx, 'session/event', f.agent.session as never, { type: 'model/selection', data: next } as never)
  expect(await f.visible()).toBe(false)
  expect((await f.post(shot)).content).toEqual([{ type: 'text', text: expect.stringContaining('unavailable') }])
  expect(f.readImageRequest).not.toHaveBeenCalled()
})

it('bounds the accepted native image while preserving native notices and using only the official store', async () => {
  const f = fixture()
  f.user('Visual preview')
  const call = f.make()
  await f.run(call)
  const warning = { type: 'text', text: 'Native notice' }
  const result = await f.post(call, [warning, picture])
  expect(result.content).toContainEqual(warning)
  expect(result.content).toContainEqual({ type: 'image', attachment: compact })
  expect(result.content).not.toContainEqual(picture)
  expect(f.readImageRequest).toHaveBeenCalledWith(picture.attachment,
    expect.objectContaining({ width: 640, maxImageBytes: 131072 }), f.signal)
  expect(f.saveImage).toHaveBeenCalledTimes(1)
})

it('reuses a small official attachment and respects redactions, errors and offloaded images', async () => {
  const f = fixture()
  f.user('视觉预览')
  const small = { type: 'image', attachment: compact }
  const projected = { kind: 'accept', content: [{ type: 'text', text: 'removed by policy' }] }
  const read = async (blocks: unknown[], decision = accept as object, isError = false) => {
    const call = f.make()
    await f.run(call)
    return f.post(call, blocks, decision, isError)
  }
  expect((await read([small])).content).toContainEqual(small)
  expect(await read([picture], projected)).toBe(projected)
  expect(await read([picture], accept, true)).toBe(accept)
  const hidden = { ...picture, offloaded: true }
  expect(await read([hidden])).toBe(accept)
  expect(f.readImageRequest).not.toHaveBeenCalled()
})

it('prevents an oversized fallback and keeps full-page and stale capture results out of thumbnail processing', async () => {
  const f = fixture()
  f.user('Visual preview')
  const full = f.make(browser, { fullPage: true })
  await f.run(full)
  expect(await f.post(full)).toBe(accept)
  const stale = f.make()
  await f.run(stale)
  f.user('Continue')
  expect((await f.post(stale)).content).toEqual([{ type: 'text', text: expect.stringContaining('expired') }])
  f.user('Visual preview')
  const oversized = f.make()
  await f.run(oversized)
  f.saveImage.mockResolvedValueOnce({ ...compact, width: 900 })
  const result = await f.post(oversized)
  expect(result.content.some((part: {type: string}) => part.type === 'image')).toBe(false)
  expect(result.content.map((part: {text: string}) => part.text).join(' ')).toMatch(/preview unavailable/i)
})

it('stops after a guard revokes access during projection and does not forward inline image bytes as text', async () => {
  const f = fixture()
  f.user('视觉预览')
  const shot = f.make()
  await f.run(shot)
  f.checkGuards.mockReturnValueOnce(undefined).mockReturnValueOnce('Access withdrawn')
  const content = (await f.post(shot, [picture, { type: 'text', text: 'data:image/png;base64,YWJj' }])).content
  expect(content.every((item: { type: string }) => item.type === 'text')).toBe(true)
  expect(JSON.stringify(content)).not.toContain('YWJj')
  expect(JSON.stringify(content)).toMatch(/unavailable/)
})

it('binds overlapping captures to their own SDK execution token and rejects the wrong window identity', async () => {
  const f = fixture()
  f.user('Visual preview')
  const page = f.make()
  const window = f.make(computer, { pid: 5, window_id: 8, include_screenshot: true })
  await f.run(page)
  await f.run(window)
  const small = { type: 'image', attachment: compact }
  const wrongWindow = await f.ctx.waterfall(f.ctx, 'tools/post-execute', window as never,
    { content: [small], value: { structuredContent: { pid: 4, window_id: 8 } } } as never, async () => accept as never)
  expect(wrongWindow).toMatchObject({ content: [{ type: 'text', text: expect.stringMatching(/unavailable/) }] })
  expect((await f.post(page, [small])).content).toContainEqual(small)
})
