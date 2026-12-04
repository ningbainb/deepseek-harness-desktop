import { afterEach, expect, it, vi } from 'vitest'
import { SshApi } from '../src/client/api.ts'
import { sshDownloadDisposition, sshDownloadFilename } from '../src/protocol.ts'

const api = new SshApi()
const file = new File(['hello'], 'upload.txt')
const encode = (value: string) => new TextEncoder().encode(value)

afterEach(() => vi.unstubAllGlobals())

it('honors an upload result at EOF even without a final newline', async () => {
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(encode('null\n{"type":"res'))
    controller.enqueue(encode('ult","ok":true,"transferredBytes":5}'))
    controller.close()
  } })
  vi.stubGlobal('fetch', async () => new Response(body))

  await expect(api.uploadFile(file, 'test', '/upload.txt')).resolves.toEqual({ transferredBytes: 5 })
  expect(body.locked).toBe(false)
})

it('settles an upload on its final frame without waiting for the response to close', async () => {
  const cancel = vi.fn()
  let stream!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    stream = controller
    controller.enqueue(encode('{"type":"result","ok":true,"transferredBytes":5}\n'))
  }, cancel })
  vi.stubGlobal('fetch', async () => new Response(body))
  const result = api.uploadFile(file, 'test', '/upload.txt')
  const completed = await Promise.race([result.then(() => true), new Promise<boolean>(resolve => setImmediate(() => resolve(false)))])
  if (!completed) stream.close()

  await expect(result).resolves.toEqual({ transferredBytes: 5 })
  expect(completed).toBe(true)
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(body.locked).toBe(false)
})

it('aborts a writable download when EOF arrives before the advertised length', async () => {
  const target = { write: vi.fn(async () => {}), close: vi.fn(async () => {}), abort: vi.fn(async () => {}) }
  vi.stubGlobal('window', { showSaveFilePicker: async () => ({ createWritable: async () => target }) })
  const response = new Response('partial', { headers: { 'content-length': '20' } })
  vi.stubGlobal('fetch', async () => response)
  const progress = vi.fn()

  await expect(api.downloadFile('test', '/download.txt', progress)).rejects.toThrow(/length/u)
  expect(target.close).not.toHaveBeenCalled()
  expect(target.abort).toHaveBeenCalledTimes(1)
  expect(progress.mock.calls.some(([frame]) => frame.phase === 'done')).toBe(false)
  expect(response.body!.locked).toBe(false)
})

it('uses the Unicode download name and ignores progress observer failures', async () => {
  const response = new Response('hello', { headers: {
    'content-length': '5',
    'content-disposition': 'attachment; filename="fallback.txt"; filename*=UTF-8\'\'%E6%8A%A5%E5%91%8A.txt',
  } })
  vi.stubGlobal('fetch', async () => response)

  const result = await api.downloadFile('test', '/remote.txt', () => { throw new Error('observer failed') })
  expect(result.filename).toBe('报告.txt')
  expect(await result.blob!.text()).toBe('hello')
  expect(response.body!.locked).toBe(false)
})

it('treats a semicolon inside a quoted download name as part of that name', () => {
  const name = "report; filename*=UTF-8''ordinary; copy.txt"
  expect(sshDownloadFilename(`attachment; filename="${name}"`, '/fallback.txt')).toBe(name.replace('*', '_'))
})

it.each([
  [String.raw`C:\logs\report.txt`, 'report.txt'],
  [String.raw`\\server\share\report.txt`, 'report.txt'],
  [String.raw`/home/test/report\backup.txt`, 'report_backup.txt'],
])('uses the remote basename when advertising %s', (path, filename) => {
  expect(sshDownloadFilename(sshDownloadDisposition(path), '/fallback.txt')).toBe(filename)
})

it('cancels the response rather than saving a fallback after the save dialog is dismissed', async () => {
  vi.stubGlobal('window', { showSaveFilePicker: async () => { throw new DOMException('cancelled', 'AbortError') } })
  const cancel = vi.fn()
  const response = new Response(new ReadableStream<Uint8Array>({ cancel }))
  vi.stubGlobal('fetch', async () => response)
  const progress = vi.fn()
  const downloading = api.downloadFile('test', '/download.txt', progress)
  const outcome = await Promise.race([
    downloading.then(() => 'saved', error => error.name),
    new Promise<string>(resolve => setImmediate(() => resolve('still reading'))),
  ])

  expect(outcome).toBe('AbortError')
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(progress).not.toHaveBeenCalled()
  expect(response.body!.locked).toBe(false)
})
