import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { installVisualPreview } from '../src/ningbaiuse-visual.ts'

const browser = 'mcp__playwright-mcp__browser_take_screenshot'
const computer = 'cua_driver_native__get_window_state'
const picture = { type: 'image', attachment: { attachmentId: 'fixture', mediaType: 'image/png', width: 1500, height: 960, bytes: 200_000 } }
const compact = { attachmentId: 'thumbnail', mediaType: 'image/webp', width: 640, height: 409, bytes: 10_722 }
const accept = { kind: 'accept' }

function fixture() {
  const ctx = new Context()
  const agent = { session: {} }, signal = new AbortController().signal
  const defs = [
    { name: browser, parameters: { properties: { type: { enum: ['png', 'jpeg'] }, fullPage: {}, scale: { enum: ['css', 'device'] } } } },
    { name: computer, parameters: { required: ['pid', 'window_id'], properties: { pid: {}, window_id: {}, max_dimension: {}, include_screenshot: {}, include_accessibility_tree: {} } } },
  ]
  const register = vi.fn()
  const checkGuards = vi.fn<() => string | undefined>(() => undefined)
  const readImageRequest = vi.fn(async () => ({ data: new Uint8Array(4), mediaType: 'image/webp', width: 640, height: 409, bytes: 4 }))
  const saveImage = vi.fn(async () => compact)
  const resolveModelInfo = vi.fn(async () => ({ inputModalities: ['text', 'image'] }))
  Object.assign(ctx, { tools: { register, checkGuards, definitions: () => defs }, attachments: { readImageRequest, saveImage }, llm: { resolveModelInfo } })
  installVisualPreview(ctx)
  const [tool, activation] = register.mock.calls[0]!
  const user = (text: string, kind = 'user') => ctx.emit(ctx, 'session/event', agent.session as never,
    { type: 'user/message', data: { source: { kind }, content: [{ type: 'text', text }] } } as never)
  const visible = () => activation.when({ agent, modelSelection: { provider: 'test', model: 'test' }, signal })
  const make = (name = browser, args: object = {}) => ({ name, agent, signal, arguments: args, token: Symbol() })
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
  f.user('给当前窗口做个视觉预览')
  f.resolveModelInfo.mockResolvedValueOnce({ inputModalities: ['text'] })
  expect(await f.visible()).toBe(false)
  expect(await f.visible()).toBe(true)
})

it('uses a current browser viewport or an explicitly addressed Windows window', async () => {
  const f = fixture()
  f.user('Visual preview')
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
