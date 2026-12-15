import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock, ImageBlock, UserMessage } from '@deepseek-ai/dsh-llm/types'
import { defineTool, type ToolDefinition, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { admittedTools, registerAgentTool, rootTools } from './ningbaiuse-registry.ts'

const edge = 640
const byteLimit = 128 * 1024
const playwright = 'mcp__playwright-mcp__browser_take_screenshot'
const devtools = 'mcp__chrome-devtools-mcp__take_screenshot'
const windows = ['cua_driver_native__get_window_state', 'mcp__cua-driver-mcp__get_window_state']
const browser = [playwright, devtools]

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function requested(message: UserMessage): boolean {
  if (message.source.kind !== 'user') return false
  let enabled = false
  for (const block of message.content) {
    if (block.type !== 'text') continue
    if (/(?:不要|不用|无需|禁止|取消|关闭|别|勿)[^。！？\n]{0,24}(?:预览|截图)|\b(?:no|not|never|skip|without|disable|don['’]t)[^.!?\n]{0,40}\b(?:preview|screenshot)|\bpreview\s+(?:off|disabled|not needed)\b/iu.test(block.text)) return false
    if (/视觉预览|画面预览|截图预览|(?:预览|看一眼)(?:一下)?(?:当前|这个)?(?:窗口|网页|浏览器)(?:的)?(?:截图|画面)|\b(?:visual preview|screenshot preview|preview (?:this |the |current )?(?:window|viewport|screenshot))\b/iu.test(block.text)) enabled = true
  }
  return enabled
}

function parameters(def: ToolDefinition, pid?: number, window_id?: number): Record<string, unknown> | undefined {
  const props = record(def.parameters.properties)
  const enumHas = (key: string, value: string) => {
    const values = record(props[key]).enum
    return Array.isArray(values) && values.includes(value)
  }
  const args: Record<string, unknown> = {}
  if (windows.includes(def.name)) {
    if (!['pid', 'window_id', 'max_dimension', 'include_accessibility_tree', 'include_screenshot'].every(key => props[key])) return
    Object.assign(args, { pid, window_id, include_screenshot: true, include_accessibility_tree: false, max_dimension: edge })
  } else if (browser.includes(def.name) && props.fullPage) {
    args.fullPage = false
    if (def.name === playwright && enumHas('scale', 'css')) args.scale = 'css'
    if (def.name === playwright && enumHas('type', 'jpeg')) args.type = 'jpeg'
    if (def.name === devtools && enumHas('format', 'jpeg')) {
      args.format = 'jpeg'
      if (props.quality) args.quality = 70
    }
  } else return
  const required = def.parameters.required
  if (Array.isArray(required) && required.some(key => typeof key !== 'string' || !(key in args))) return
  return args
}

function previewCapture(exec: ToolExecution): boolean {
  const args = record(exec.arguments)
  if (windows.includes(exec.name)) {
    // The provider validates HWND ownership; never request a desktop-wide capture.
    return positiveId(args.pid) && positiveId(args.window_id)
      && args.include_screenshot !== false && Object.keys(args).every(key =>
        ['pid', 'window_id', 'include_screenshot', 'include_accessibility_tree', 'max_dimension', 'max_elements', 'query'].includes(key))
  }
  return browser.includes(exec.name) && args.fullPage !== true
    && Object.keys(args).every(key => ['scale', 'type', 'format', 'quality', 'fullPage'].includes(key))
}

function positiveId(id: unknown): boolean {
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0
}

function fits(ref: Pick<ImageBlock['attachment'], 'width' | 'height' | 'bytes'>): boolean {
  return Number.isSafeInteger(ref.width) && ref.width > 0 && ref.width <= edge
    && Number.isSafeInteger(ref.height) && ref.height > 0 && ref.height <= edge
    && Number.isSafeInteger(ref.bytes) && ref.bytes > 0 && ref.bytes <= byteLimit
}

function previewText(block: ContentBlock): ContentBlock[] {
  if (block.type !== 'text') return []
  // A provider may emit a data URI or inline encoded raster in Markdown or
  // JSON alongside its actual ImageBlock. Only the admitted attachment is visual evidence.
  if (/data:image\/[^,\s]+,|(?:^|[^\w/+])[a-z0-9/+]{256,}={0,2}/iu.test(block.text)) {
    return [{ type: 'text', text: 'Inline encoded image omitted.' }]
  }
  return [block]
}

async function thumbnail(store: Context['attachments'], block: ImageBlock, signal: AbortSignal): Promise<ImageBlock> {
  if (fits(block.attachment)) return block
  const { width, height } = block.attachment
  const scale = Math.min(1, edge / Math.max(width, height))
  const variant = await store.readImageRequest(block.attachment, {
    width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)),
    imageTargetBytes: 64 * 1024, maxImageBytes: byteLimit,
  }, signal)
  signal.throwIfAborted()
  if (!fits(variant) || variant.data.byteLength !== variant.bytes) throw new Error('Invalid request image')
  const attachment = await store.saveImage({ data: variant.data, mediaType: variant.mediaType, name: 'visual-preview' })
  if (!fits(attachment)) throw new Error('Invalid normalized image')
  return { type: 'image', attachment }
}

/** Optional projection of an accepted native screenshot. The provider owns capture, approval, and image admission. */
export function installVisualPreview(ctx: Context): void {
  const advertised = new WeakSet<object>()
  const epochs = new WeakMap<object, object>()
  // One entry per in-flight capture even when the same Agent overlaps calls.
  // Both the policy waterfall and terminal-only SDK outcomes release it.
  type ModelCheck = { provider: string; model: string; controller: AbortController; images: boolean }
  const capturing = new Map<ToolExecution['token'], { epoch: object; check?: ModelCheck }>()

  // Step capture is synchronous immediately after inbox claim. Start the optional
  // lookup on insertion, but publish nothing until claim and positive image support.
  const checks = new Map<Agent, ModelCheck>()
  function clear(agent: Agent) {
    checks.get(agent)?.controller.abort()
    checks.delete(agent)
  }
  function supportsPreview(agent: Agent): boolean {
    const route = agent.model.current()
    if (!route || !rootTools(ctx, agent).some(def => parameters(def))) return false
    const previous = checks.get(agent)
    if (previous && previous.provider === route.provider && previous.model === route.model) return previous.images
    clear(agent)
    const { provider, model } = route
    const check = { provider, model, controller: new AbortController(), images: false }
    checks.set(agent, check)
    void ctx.llm.resolveModelInfo(provider, model, check.controller.signal).then(info => {
      if (checks.get(agent) !== check || !info.inputModalities?.includes('image')) return
      check.images = true
      availability.refresh(agent.session)
    }, () => { /* Unknown model capabilities keep the preview hidden. */ })
    return false
  }
  function invalidate(provider?: string) {
    for (const [agent, check] of checks) if (!provider || provider === check.provider) clear(agent)
    availability.refreshAll()
  }
  ctx.on('llm/adapters-updated', () => invalidate())
  ctx.on('llm/models-updated', provider => invalidate(provider))
  ctx.on('agent/disposed', ({ agent }) => clear(agent))
  ctx.effect(() => () => { for (const agent of checks.keys()) clear(agent) }, 'ningbaiuse: preview capabilities')
  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    if (requested(message)) supportsPreview(agent)
  })
  ctx.on('agent/inbox/discarded', ({ agent, message }) => {
    if (requested(message) && !advertised.has(agent.session)) clear(agent)
  })
  ctx.on('agent/inbox/claimed', ({ agent, message }) => {
    if (message.source.kind !== 'user') return
    if (requested(message)) advertised.add(agent.session)
    else advertised.delete(agent.session)
    availability.refresh(agent.session)
  })
  ctx.on('session/event', (session, event) => {
    if (event.type === 'model/selection') {
      for (const [agent, check] of checks) {
        if (agent.session === session && (event.data.provider !== check.provider || event.data.model !== check.model)) clear(agent)
      }
      availability.refresh(session)
      return
    }
    if (event.type === 'user/message' && event.data.source.kind !== 'user') return
    // permission/preset is supplied by the optional official permission plugin.
    if (!['turn/start', 'turn/end', 'permission/preset', 'user/message'].includes(event.type)) return
    epochs.delete(session)
    advertised.delete(session)
    if (event.type === 'user/message' && requested(event.data)) {
      advertised.add(session)
      epochs.set(session, {})
    } else if (event.type !== 'turn/start') {
      // Keep only confirmed model metadata between turns. Permission changes also
      // retire that metadata, while approval and capture epochs never carry over.
      for (const [agent, check] of checks) {
        if (agent.session === session && (!check.images || ['permission/preset'].includes(event.type))) clear(agent)
      }
    }
    availability.refresh(session)
  })
  const availability = registerAgentTool(ctx, defineTool({
    name: 'ningbaiuse_preview',
    description: 'Prepare a compact visual preview. Call the returned native observation once. Use a fresh accessibility snapshot for actions.',
    parameters: {
      surface: { type: 'string', enum: ['browser', 'computer'], required: true },
      pid: { type: 'integer', description: 'Windows PID from the selected native window.' },
      window_id: { type: 'integer', description: 'HWND from the same native window.' },
    },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute({ surface, pid, window_id }, exec) {
      exec.signal.throwIfAborted()
      if (!exec.agent || !epochs.has(exec.agent.session) || !supportsPreview(exec.agent)) {
        throw new Error('Request a visual preview in the current turn on an image-capable model.')
      }
      if (surface === 'computer' && !(positiveId(pid) && positiveId(window_id))) {
        throw new Error('Supply the pid and window_id from the same native window.')
      }
      const visible = admittedTools(ctx, exec)
      for (const name of surface === 'browser' ? browser : windows) {
        const native = visible.find(def => def.name === name)
        const args = native && parameters(native, pid, window_id)
        if (args) return 'Next call ' + name + ' with ' + JSON.stringify(args) + '.'
      }
      throw new Error('A compatible native screenshot tool is not available in this session.')
    },
  }), agent => advertised.has(agent.session) && supportsPreview(agent))

  ctx.on('tools/execute', (exec, next) => {
    const agent = exec.agent
    const epoch = agent && epochs.get(agent.session)
    if (agent && epoch && previewCapture(exec)) capturing.set(exec.token, { epoch, check: checks.get(agent) })
    return next()
  })
  ctx.on('tools/post-execute', (exec, result, next) => {
    const agent = exec.agent
    const capture = capturing.size && capturing.get(exec.token)
    if (!agent || !capture) return next()
    capturing.delete(exec.token)
    const { epoch, check } = capture
    return next().then(async decision => {
      if (result.isError || decision.kind !== 'accept' || decision.content !== undefined || decision.value !== undefined) return decision
      const images = result.content.filter((block): block is ImageBlock => block.type === 'image')
      if (images.length === 1 && images[0]!.offloaded) return decision
      const content = result.content.flatMap(previewText)
      if (exec.signal.aborted || epoch !== epochs.get(agent.session)) {
        content.push({ type: 'text', text: 'Visual preview expired. Request a fresh preview.' })
        return { ...decision, content }
      }
      try {
        if (!check?.images || checks.get(agent) !== check || ctx.tools.checkGuards(exec)) throw new Error('Capture permission expired')
        if (images.length !== 1) throw new Error('Expected a single image')
        if (windows.includes(exec.name)) {
          const target = record(record(result.value).structuredContent)
          const args = record(exec.arguments)
          if (target.pid !== args.pid || target.window_id !== args.window_id) throw new Error('Window identity changed')
        }
        const image = await thumbnail(ctx.attachments, images[0]!, exec.signal)
        exec.signal.throwIfAborted()
        if (epoch !== epochs.get(agent.session) || checks.get(agent) !== check || ctx.tools.checkGuards(exec)) throw new Error('Preview expired')
        content.push({ type: 'text', text: 'Visual preview (' + image.attachment.width + ' x ' + image.attachment.height
          + '). Use the native accessibility snapshot for control references.' }, image)
      } catch {
        content.push({ type: 'text', text: 'Visual preview unavailable. Use the native accessibility snapshot.' })
      }
      return { ...decision, content }
    })
  }, { prepend: true })
  ctx.on('tools/result', exec => {
    if (capturing.size) capturing.delete(exec.token)
  })
}
