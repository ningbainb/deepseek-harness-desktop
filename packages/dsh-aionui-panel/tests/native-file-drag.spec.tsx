/** @vitest-environment jsdom */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { DragFileInlay, type DragFileInjected } from '../src/client/drag/DragFileInlay.tsx'
import { FileAttachmentQueue, attachmentReference } from '../src/client/drag/attachments.ts'
import { FILE_DRAG_MIME, processImageFilesSequentially } from '../src/client/drag/file-drag.ts'

vi.mock('../src/client/drag/file-drag.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/client/drag/file-drag.ts')>(),
  processImageFilesSequentially: vi.fn(async (files: readonly File[]) => files),
}))

let root: Root | undefined
let container: HTMLDivElement
const cleanups: (() => void)[] = []
afterEach(() => {
  if (root) act(() => root!.unmount())
  root = undefined
  container?.remove()
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

function render(props: Partial<DragFileInjected> = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root!.render(<DragFileInlay {...{ insertPath: vi.fn(), ...props } as never} />))
}

function drag(type: string, files: File[], internalPath?: string, target: Element = container) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: {
    types: internalPath ? [FILE_DRAG_MIME] : ['Files'],
    files,
    items: files.map(file => ({ kind: 'file', type: file.type })),
    getData: () => internalPath ?? '',
  } })
  act(() => target.dispatchEvent(event))
  return event
}

it('yields ordinary PDF, code and mixed drops to one native handler', () => {
  const addFiles = vi.fn(), legacyAdd = vi.fn(), insertPath = vi.fn()
  const queue = { subscribe: () => () => {}, snapshot: () => emptyEntries, add: legacyAdd }
  render({ addFiles, insertPath, fileQueue: queue as never })
  const native = vi.fn()
  document.addEventListener('drop', native)
  cleanups.push(() => document.removeEventListener('drop', native))
  for (const files of [
    [new File(['pdf'], 'report.pdf', { type: 'application/pdf' })],
    [new File(['code'], 'main.ts', { type: 'text/plain' })],
    [new File(['png'], 'diagram.png', { type: 'image/png' }), new File(['pdf'], 'report.pdf')],
  ]) {
    expect(drag('dragenter', files).defaultPrevented).toBe(false)
    expect(drag('dragover', files).defaultPrevented).toBe(false)
    expect(drag('drop', files).defaultPrevented).toBe(false)
  }
  expect(native).toHaveBeenCalledTimes(3)
  expect(addFiles).not.toHaveBeenCalled()
  expect(legacyAdd).not.toHaveBeenCalled()
  expect(insertPath).not.toHaveBeenCalled()
  expect(container.querySelector('[data-dsh-file-attachments]')).toBeNull()
})
const emptyEntries: never[] = []

it('retains internal workspace path dragging with native uploads enabled', () => {
  const insertPath = vi.fn()
  render({ addFiles: vi.fn(), insertPath })
  expect(drag('drop', [], './src/main.ts').defaultPrevented).toBe(true)
  expect(insertPath).toHaveBeenCalledExactlyOnceWith('./src/main.ts')
})

it('routes a desktop document drop to its addressed conversation and leaves ambiguous background drops alone', () => {
  const first = vi.fn(), second = vi.fn()
  const queue = (add: typeof first) => ({ subscribe: () => () => {}, snapshot: () => emptyEntries, add })
  render({ fileQueue: queue(first) as never, documentDrop: true, addFiles: vi.fn() })
  container.setAttribute('data-conversation-content', '')
  const other = document.createElement('div')
  other.setAttribute('data-conversation-content', '')
  other.innerHTML = '<section data-composer-seat><div class="dock"></div><textarea></textarea></section>'
  document.body.append(other)
  const peer = createRoot(other.querySelector('.dock')!)
  act(() => peer.render(<DragFileInlay {...{ insertPath: vi.fn(), fileQueue: queue(second), documentDrop: true, addFiles: vi.fn() } as never} />))
  cleanups.push(() => { act(() => peer.unmount()); other.remove() })
  const file = new File(['second session notes'], 'notes.pdf', { type: 'application/pdf' })
  expect(drag('drop', [file], undefined, other.querySelector('textarea')!).defaultPrevented).toBe(true)
  expect(second).toHaveBeenCalledExactlyOnceWith([file])
  expect(first).not.toHaveBeenCalled()
  expect(drag('drop', [file], undefined, document.body).defaultPrevented).toBe(false)
  expect(second).toHaveBeenCalledTimes(1)
  expect(first).not.toHaveBeenCalled()
})

it('compresses mixed drops and admits one ordered batch without a second upload', async () => {
  const addFiles = vi.fn(() => true), addImages = vi.fn(() => true)
  const large = new File(['png'], 'large.png', { type: 'image/png' })
  Object.defineProperty(large, 'size', { value: 3 * 1024 * 1024 })
  const compressed = new File(['small'], 'large.png', { type: 'image/png' })
  vi.mocked(processImageFilesSequentially).mockResolvedValueOnce([compressed])
  const pdf = new File(['pdf'], 'report.pdf'), code = new File(['code'], 'main.ts')
  render({ addFiles, addImages })
  expect(drag('drop', [pdf, large, code]).defaultPrevented).toBe(true)
  await act(async () => { await Promise.resolve() })
  expect(addFiles).toHaveBeenCalledExactlyOnceWith([pdf, compressed, code])
  expect(addImages).not.toHaveBeenCalled()
})

it('does not admit a stale compressed batch after session teardown', async () => {
  let finish!: (files: File[]) => void
  vi.mocked(processImageFilesSequentially).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const addFiles = vi.fn(() => true), large = new File(['png'], 'large.png', { type: 'image/png' })
  Object.defineProperty(large, 'size', { value: 3 * 1024 * 1024 })
  render({ addFiles, addImages: vi.fn(() => true) })
  drag('drop', [large])
  act(() => root!.unmount()); root = undefined
  await act(async () => { finish([large]); await Promise.resolve() })
  expect(addFiles).not.toHaveBeenCalled()
})

it('retains the legacy upload path on older shells', () => {
  const add = vi.fn(), queue = { subscribe: () => () => {}, snapshot: () => emptyEntries, add }
  render({ fileQueue: queue as never })
  const file = new File(['pdf'], 'report.pdf')
  expect(drag('drop', [file]).defaultPrevented).toBe(true)
  expect(add).toHaveBeenCalledExactlyOnceWith([file])
  expect(container.querySelector('input[type="file"]')).not.toBeNull()
})

it('keeps missing legacy references visible without a duplicate file picker', async () => {
  const reference = attachmentReference('missing.pdf', './.dsh-attachments/session/file/missing.pdf')
  const queue = new FileAttachmentQueue({ read: () => reference, subscribe: () => () => {}, insert: () => true, remove: vi.fn() }, vi.fn(), async () => false)
  cleanups.push(() => queue.dispose())
  render({ addFiles: vi.fn(), fileQueue: queue })
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  expect(container.querySelector('[data-state="failed"]')).not.toBeNull()
  expect(container.textContent).toContain('missing.pdf')
  expect(container.querySelector('[role="alert"]')).not.toBeNull()
  expect(container.querySelector('input[type="file"]')).toBeNull()
})

function pasteFiles(target: Element, files: File[]) {
  const event = new Event('paste', { bubbles: true, cancelable: true, composed: true })
  Object.defineProperty(event, 'clipboardData', { value: {
    items: files.map(file => ({ kind: 'file', type: file.type, getAsFile: () => file })),
  } })
  act(() => { target.dispatchEvent(event) })
  return event
}

function oversizedPng() {
  return new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'diagram.png', { type: 'image/png' })
}

it('leaves a large-image paste in another editor to that editor', async () => {
  const addImages = vi.fn(() => true)
  render({ addImages })
  container.setAttribute('data-composer-seat', '')
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  const editor = document.createElement('textarea')
  dialog.append(editor)
  document.body.append(dialog)
  cleanups.push(() => dialog.remove())
  const receive = vi.fn()
  editor.addEventListener('paste', receive)
  const event = pasteFiles(editor, [oversizedPng()])
  await act(async () => {})
  expect(event.defaultPrevented).toBe(false)
  expect(receive).toHaveBeenCalledOnce()
  expect(addImages).not.toHaveBeenCalled()
})

it('preprocesses a large image only for the composer where it was pasted', async () => {
  const first = vi.fn(() => true), second = vi.fn(() => true)
  render({ addImages: first })
  container.setAttribute('data-composer-seat', '')
  const seat = document.createElement('div')
  seat.setAttribute('data-composer-seat', '')
  seat.innerHTML = '<div class="dock"></div><div data-composer-card><textarea></textarea></div>'
  document.body.append(seat)
  const other = createRoot(seat.querySelector('.dock')!)
  act(() => other.render(<DragFileInlay {...{ insertPath: vi.fn(), addImages: second } as never} />))
  cleanups.push(() => { act(() => other.unmount()); seat.remove() })
  const file = oversizedPng()
  expect(pasteFiles(seat.querySelector('textarea')!, [file]).defaultPrevented).toBe(true)
  await act(async () => {})
  expect(first).not.toHaveBeenCalled()
  expect(second).toHaveBeenCalledExactlyOnceWith([file])
})

it('retains large-image preprocessing for a background paste with one composer', async () => {
  const addImages = vi.fn(() => true)
  render({ addImages })
  container.setAttribute('data-composer-seat', '')
  const file = oversizedPng()
  expect(pasteFiles(document.body, [file]).defaultPrevented).toBe(true)
  await act(async () => {})
  expect(addImages).toHaveBeenCalledExactlyOnceWith([file])
})

it('keeps every pasted file in order when one image needs preprocessing', async () => {
  const addFiles = vi.fn(() => true), addImages = vi.fn(() => true)
  render({ addFiles, addImages })
  container.setAttribute('data-composer-seat', '')
  const editor = document.createElement('textarea'), card = document.createElement('div')
  card.setAttribute('data-composer-card', '')
  container.append(card)
  card.append(editor)
  const pdf = new File(['pdf'], 'notes.pdf', { type: 'application/pdf' })
  const png = oversizedPng(), small = new File(['small'], 'diagram.jpg', { type: 'image/jpeg' })
  const text = new File(['draft'], 'draft.txt', { type: 'text/plain' })
  vi.mocked(processImageFilesSequentially).mockResolvedValueOnce([small])
  expect(pasteFiles(editor, [pdf, png, text]).defaultPrevented).toBe(true)
  await act(async () => {})
  expect(addFiles).toHaveBeenCalledExactlyOnceWith([pdf, small, text])
  expect(addImages).not.toHaveBeenCalled()
})

it('retains non-image files in the legacy queue for mixed clipboard files', async () => {
  const add = vi.fn(), addImages = vi.fn(() => true)
  const queue = { subscribe: () => () => {}, snapshot: () => emptyEntries, add }
  render({ fileQueue: queue as never, addImages })
  container.setAttribute('data-composer-seat', '')
  const file = new File(['notes'], 'notes.txt', { type: 'text/plain' }), png = oversizedPng()
  expect(pasteFiles(document.body, [file, png]).defaultPrevented).toBe(true)
  await act(async () => {})
  expect(add).toHaveBeenCalledExactlyOnceWith([file])
  expect(addImages).toHaveBeenCalledExactlyOnceWith([png])
})
