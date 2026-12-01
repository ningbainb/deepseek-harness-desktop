import { createHash, randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { Context, ToolDefinition, ToolRunContext, WebRoute } from './sdk-adapter.ts'
import {
  IMAGE_INPUTS, IMAGE_OUTPUTS, MAX_MEDIA_FILES, MAX_MEDIA_INPUT_BYTES, PDF_OPERATIONS,
  type ImageCrop, type ImageTransform, type MediaInput, type MediaJob, type PdfOperation, type PdfTransform,
} from '../core/media-types.ts'
import { MEDIA_API, MEDIA_HEADER, MEDIA_IMAGE_TOOL, MEDIA_PDF_TOOL, validMediaJobId, type MediaReceipt } from '../core/media-protocol.ts'
import { withIngestJob } from './document.ts'
import { MediaStore, type MediaOwner } from './media-store.ts'
import { runParseWorker } from './worker.ts'
import { openWorkspaceFile } from './workspace.ts'

type Session = NonNullable<ToolRunContext['agent']>['session']
type ReadScope = (ctx: Context, session: Session, signal: AbortSignal) => MediaOwner
type WriteScope = (ctx: Context, session: Session, signal: AbortSignal, owner: MediaOwner) => void
type MediaOptions = { kind: 'pdf'; options: PdfTransform } | { kind: 'image'; options: ImageTransform }
interface MediaSelection {
  options: MediaOptions
  paths: string[]
}

interface PasswordAction {
  owner: MediaOwner
  selection: MediaSelection
  sourceHash: string
  expiresAt: number
  attempts: number
  busy: boolean
}

const MAX_PENDING_PASSWORDS = 24
const PENDING_PASSWORD_MS = 10 * 60_000
const MAX_BODY = 2_048
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

const pathsSchema = { type: 'array', items: { type: 'string', maxLength: 4096 }, minItems: 1, maxItems: MAX_MEDIA_FILES } as const
const formatSchema = { type: 'string', enum: [...IMAGE_OUTPUTS] } as const
const watermarkSchema = { type: 'string', minLength: 1, maxLength: 80 } as const
const dimensionSchema = { type: 'integer', minimum: 1, maximum: 8192 } as const
const output: NonNullable<ToolDefinition['output']> = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
  presentationMeta: (_args, value) => value,
}

function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Media options must be an object.')
  return input as Record<string, unknown>
}

function bounded(value: unknown, name: string, min: number, max: number, integer = true): number | undefined {
  if (value === undefined) return
  if (typeof value !== 'number' || !Number.isFinite(value) || (integer && !Number.isInteger(value)) || value < min || value > max) {
    throw new Error('Invalid ' + name + ' argument.')
  }
  return value
}

function optionalText(value: unknown, name: string, max: number): string | undefined {
  if (value === undefined) return
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f\u007f]/u.test(value)) {
    throw new Error('Invalid ' + name + ' argument.')
  }
  return value
}

function listed<T extends string>(value: unknown, accepted: readonly T[], name: string): T | undefined {
  if (value === undefined) return
  const selected = accepted.find(choice => choice === value)
  if (selected === undefined) throw new Error('Invalid ' + name + ' argument.')
  return selected
}

function selectOptions(tool: string, value: unknown): MediaSelection {
  const args = object(value)
  if (!Array.isArray(args.paths) || args.paths.length < 1 || args.paths.length > MAX_MEDIA_FILES
    || args.paths.some(value => typeof value !== 'string' || value.length < 1 || value.length > 4096)) throw new Error('Select between 1 and 20 workspace files.')
  const paths = args.paths as string[]
  const format = listed(args.format, IMAGE_OUTPUTS, 'image format')
  const watermark = optionalText(args.watermark, 'watermark', 80)
  if (tool === MEDIA_IMAGE_TOOL) {
    const width = bounded(args.width, 'width', 1, 8192)
    const height = bounded(args.height, 'height', 1, 8192)
    const quality = bounded(args.quality, 'quality', 1, 100)
    let crop: ImageCrop | undefined
    if (args.crop !== undefined) {
      const box = object(args.crop)
      const left = bounded(box.left, 'crop left', 0, 8191)
      const top = bounded(box.top, 'crop top', 0, 8191)
      const width = bounded(box.width, 'crop width', 1, 8192)
      const height = bounded(box.height, 'crop height', 1, 8192)
      if (left === undefined || top === undefined || width === undefined || height === undefined) {
        throw new Error('The crop requires left, top, width and height.')
      }
      crop = { left, top, width, height }
    }
    return { paths, options: { kind: 'image', options: { format, watermark, width, height, crop, quality } } }
  }
  const operation = listed(args.operation, PDF_OPERATIONS, 'PDF operation')
  if (!operation) throw new Error('Select a PDF operation.')
  if (operation === 'merge' && paths.length < 2) throw new Error('PDF merge needs at least two files.')
  if (operation !== 'merge' && operation !== 'from-images' && paths.length !== 1) throw new Error('This PDF operation needs exactly one input file.')
  if ('password' in args) throw new Error('Enter the PDF password in the local conversation card.')
  const pages = optionalText(args.pages, 'page selection', 256)
  const degrees = bounded(args.degrees, 'rotation angle', 90, 270)
  const targets = { targetMb: bounded(args.targetMb, 'target size', 0.01, 64, false), dpi: bounded(args.dpi, 'DPI', 36, 360) }
  if (operation === 'delete-pages' && !pages) throw new Error('Select the one-based pages to delete.')
  if (operation === 'rotate' && degrees !== 90 && degrees !== 180 && degrees !== 270) throw new Error('Rotate by 90, 180 or 270 degrees.')
  if (operation === 'watermark' && !watermark) throw new Error('Enter the watermark text.')
  if (operation === 'compress' && !targets.targetMb) throw new Error('Enter the target output size in MB.')
  if (args.allowRasterization !== undefined && typeof args.allowRasterization !== 'boolean') {
    throw new Error('Rasterization requires an explicit true or false.')
  }
  const options: PdfTransform = { operation, pages, degrees: degrees as PdfTransform['degrees'], watermark,
    targetBytes: targets.targetMb ? Math.floor(targets.targetMb * 1_000_000) : undefined, dpi: targets.dpi, format,
    allowRasterization: args.allowRasterization === true }
  return { paths, options: { kind: 'pdf', options } }
}

function operationOf(selection: MediaSelection): PdfOperation | 'image' {
  return selection.options.kind === 'pdf' ? selection.options.options.operation : 'image'
}

async function openInputs(owner: MediaOwner, selection: MediaSelection, signal: AbortSignal): Promise<MediaInput[]> {
  const operation = operationOf(selection)
  const formats = operation === 'image' || operation === 'from-images' ? IMAGE_INPUTS : ['pdf'] as const
  const result: MediaInput[] = []
  let total = 0
  for (const path of selection.paths) {
    const input = await openWorkspaceFile<MediaInput['format']>(owner.root, path, formats, signal)
    total += input.bytes.byteLength
    if (total > MAX_MEDIA_INPUT_BYTES) throw new Error('Combined media input exceeds the 64 MiB limit.')
    result.push({ name: basename(path.replaceAll('\\', '/')), ...input })
  }
  return result
}

function digest(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex') }

function sameOwner(a: MediaOwner, b: MediaOwner): boolean {
  return a.principalId === b.principalId && a.sessionId === b.sessionId && a.workspaceId === b.workspaceId && a.root === b.root
}

function send(res: ServerResponse, status: number, body: unknown): void {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff' }).end(JSON.stringify(body))
}

async function httpBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!/^application\/json(?:;|$)/iu.test(req.headers['content-type'] ?? '')) throw new Error('JSON required.')
  const parts: Buffer[] = []
  let size = 0
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(part)
    parts.push(bytes)
    size += bytes.byteLength
    if (size > MAX_BODY) throw new Error('Request too large.')
  }
  return object(JSON.parse(Buffer.concat(parts, size).toString('utf8')))
}

function mayUseMediaRoute(req: IncomingMessage, peer: Parameters<WebRoute['handler']>[2]): boolean {
  if (peer?.principal.kind !== 'owner' || !LOOPBACK.has(req.socket.remoteAddress ?? '')
    || req.headers[MEDIA_HEADER] !== '1' || req.headers['sec-fetch-site'] === 'cross-site') return false
  if (req.headers.origin === undefined) return true
  try { return new URL(req.headers.origin).host === req.headers.host } catch { return false }
}

interface DesktopCapabilities {
  register(id: string, definitions: readonly ToolDefinition[], producer: Context): () => void
}

export function mountMediaTools(ctx: Context, readScope: ReadScope, writeScope: WriteScope): void {
  const pending = new Map<string, PasswordAction>()
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const store = new MediaStore(home)

  function prune(): void {
    const now = Date.now()
    for (const [id, job] of pending) if (!job.busy && job.expiresAt <= now) pending.delete(id)
  }

  async function execute(owner: MediaOwner, selection: MediaSelection, id: string, signal: AbortSignal,
    requireWrite: () => void, password?: string, expectedHash?: string): Promise<MediaReceipt> {
    const result = await withIngestJob(async () => {
      const inputs = await openInputs(owner, selection, signal)
      if (expectedHash && digest(inputs[0]!.bytes) !== expectedHash) throw new Error('The selected input has changed.')
      const job: MediaJob = selection.options.kind === 'pdf' ? { ...selection.options, inputs, password } : { ...selection.options, inputs }
      signal.throwIfAborted()
      requireWrite()
      return runParseWorker({ kind: 'media', job }, { signal, timeoutMs: 45_000, retire: password !== undefined })
    })
    return store.save(owner, id, operationOf(selection), result, () => {
      signal.throwIfAborted()
      requireWrite()
    })
  }

  const image: ToolDefinition = {
    name: MEDIA_IMAGE_TOOL,
    description: 'Locally create fresh PNG, JPEG or WebP copies of workspace images. Supports batch format conversion, cropping then resizing to fit the requested dimensions, and a text watermark. Generated copies always omit EXIF and GPS. Existing files stay untouched.',
    parameters: { type: 'object', properties: { paths: pathsSchema, format: formatSchema, width: dimensionSchema, height: dimensionSchema,
      crop: { type: 'object', properties: { left: { ...dimensionSchema, minimum: 0 }, top: { ...dimensionSchema, minimum: 0 },
        width: dimensionSchema, height: dimensionSchema }, required: ['left', 'top', 'width', 'height'], additionalProperties: false },
      watermark: watermarkSchema, quality: { type: 'integer', minimum: 1, maximum: 100 } },
    required: ['paths'], additionalProperties: false },
    output,
    execute: (value, tool) => applyTool(MEDIA_IMAGE_TOOL, value, tool),
  }

  const pdf: ToolDefinition = {
    name: MEDIA_PDF_TOOL,
    description: 'Locally create new PDF or image output from workspace files. Merge, split, remove selected pages, rotate, add page numbers, add a tiled text watermark, compress to an MB target, encrypt to AES-256, decrypt with a known password, or convert PDF pages and images. Only allow rasterization when the user has approved losing searchable page text. Passwords must be entered in the local result card, never in chat or tool fields.',
    parameters: { type: 'object', properties: { paths: pathsSchema, operation: { type: 'string', enum: [...PDF_OPERATIONS] },
      pages: { type: 'string', maxLength: 256, description: 'One-based range such as 2-4,7.' },
      degrees: { type: 'integer', enum: [90, 180, 270] }, watermark: watermarkSchema,
      targetMb: { type: 'number', minimum: 0.01, maximum: 64 }, format: formatSchema,
      dpi: { type: 'integer', minimum: 36, maximum: 360 }, allowRasterization: { type: 'boolean' } },
    required: ['paths', 'operation'], additionalProperties: false },
    output,
    execute: (value, tool) => applyTool(MEDIA_PDF_TOOL, value, tool),
  }

  async function applyTool(name: string, value: unknown, tool: ToolRunContext) {
    if (!tool.agent) throw new Error('Media processing needs an active session.')
    const session = tool.agent.session
    const owner = readScope(ctx, session, tool.signal)
    const requireWrite = () => writeScope(ctx, session, tool.signal, owner)
    requireWrite()
    const selection = selectOptions(name, value)
    const operation = operationOf(selection)
    const id = randomUUID()
    if (operation === 'encrypt' || operation === 'decrypt') {
      prune()
      if (pending.size >= MAX_PENDING_PASSWORDS) throw new Error('Too many media actions are pending.')
      const sourceHash = await withIngestJob(async () => digest((await openInputs(owner, selection, tool.signal))[0]!.bytes))
      requireWrite()
      pending.set(id, { owner, selection, sourceHash, expiresAt: Date.now() + PENDING_PASSWORD_MS, attempts: 0, busy: false })
      return { id, operation, needsPassword: true, filename: basename(selection.paths[0]!.replaceAll('\\', '/')) }
    }
    const signal = AbortSignal.any([tool.signal, AbortSignal.timeout(60_000)])
    return execute(owner, selection, id, signal, requireWrite)
  }

  ctx.inject(['tools', 'workspaceRegistry', 'userScope', 'desktopCapabilities' as never], scope => {
    const capabilities = scope.get('desktopCapabilities' as never, false) as DesktopCapabilities | undefined
    return capabilities?.register('pdf-image', [pdf, image], scope)
  })
  ctx.inject(['webServer', 'sessions', 'workspaceRegistry', 'userScope'], scope => scope.webServer.register({
    kind: 'prefix', path: MEDIA_API, auth: 'required',
    async handler(req, res, peer) {
      if (!mayUseMediaRoute(req, peer)) { send(res, 403, { error: 'forbidden' }); return }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const action = url.pathname.slice(MEDIA_API.length)
      const status = action === '/status' && req.method === 'GET'
      if (!status && (req.method !== 'POST' || (action !== '/password' && action !== '/undo'))) {
        send(res, 404, { error: 'unavailable' }); return
      }
      const disconnect = new AbortController()
      const abort = () => disconnect.abort()
      res.once('close', abort)
      const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(60_000)])
      try {
        const body = status ? Object.fromEntries(url.searchParams) : await httpBody(req)
        const { id, sessionId } = body
        if (!validMediaJobId(id) || typeof sessionId !== 'string' || sessionId.length < 1 || sessionId.length > 160) {
          send(res, 400, { error: 'invalid' }); return
        }
        const session = scope.sessions.get(sessionId as Parameters<typeof scope.sessions.get>[0])
        if (!session) { send(res, 404, { error: 'unavailable' }); return }
        const owner = readScope(scope, session, signal)
        const requireWrite = () => writeScope(scope, session, signal, owner)
        prune()
        const job = pending.get(id)
        if (status) {
          if (job && sameOwner(owner, job.owner)) {
            send(res, 200, { needsPassword: true }); return
          }
          send(res, 200, { result: await store.status(owner, id), root: owner.root }); return
        }
        requireWrite()
        if (action === '/undo') {
          await store.undo(owner, id, requireWrite)
          send(res, 200, { undone: true }); return
        }
        const password = body.password
        if (!job || !sameOwner(owner, job.owner) || job.busy || job.attempts >= 4 || typeof password !== 'string'
          || !password.length || Buffer.byteLength(password, 'utf8') > 127 || password.includes('\u0000')) {
          send(res, 409, { error: 'unavailable' }); return
        }
        delete body.password
        job.busy = true
        job.attempts++
        try {
          const receipt = await execute(owner, job.selection, id, signal, requireWrite, password, job.sourceHash)
          pending.delete(id)
          send(res, 200, { result: receipt, root: owner.root })
        } finally {
          if (job.attempts >= 4) pending.delete(id)
          job.busy = false
        }
      } catch {
        send(res, 409, { error: 'unavailable' })
      } finally {
        res.off('close', abort)
      }
    },
  } satisfies WebRoute))
}