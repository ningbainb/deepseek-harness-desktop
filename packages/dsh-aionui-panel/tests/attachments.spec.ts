import { expect, it, vi } from 'vitest'
import { FileAttachmentQueue, attachmentReference, replaceAttachmentText } from '../src/client/drag/attachments.ts'
import { insertPathIntoDraft } from '../src/client/drag/file-drag.ts'

function draft(text = 'keep my draft') {
  const listeners = new Set<() => void>()
  const set = (value: string) => { text = value; for (const fn of listeners) fn(); return true }
  const replace = (from: string, to: string, offset?: number) => {
    const next = replaceAttachmentText(text, from, to, offset)
    return next !== undefined && set(next)
  }
  return { read: () => text, insert: (reference: string) => set(insertPathIntoDraft(text, reference)),
    remove: (reference: string, offset?: number) => replace(reference, '', offset), replace,
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } } }
}
it('serializes mixed files, retains failed items and does not erase the draft', async () => {
  const telemetry = vi.fn()
  vi.stubGlobal('dshDesktop', { recordFeatureEvent: telemetry })
  const input = draft()
  const upload = vi.fn().mockResolvedValueOnce({ path: './.dsh-attachments/s/one/report.pdf' }).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ path: './.dsh-attachments/s/two/code.ts' })
  const queue = new FileAttachmentQueue(input, upload)
  queue.add([new File(['pdf'], 'report.pdf'), new File(['code'], 'code.ts')])
  await vi.waitFor(() => expect(queue.snapshot().map(item => item.state)).toEqual(['ready', 'failed']))
  expect(input.read()).toContain('keep my draft')
  expect(input.read()).toContain('report.pdf')
  expect(input.read()).not.toContain('code.ts')
  queue.retry(queue.snapshot()[1]!.id)
  await vi.waitFor(() => expect(queue.snapshot().every(item => item.state === 'ready')).toBe(true))
  queue.remove(queue.snapshot()[0]!.id)
  expect(input.read()).not.toContain('report.pdf')
  expect(input.read()).toContain('code.ts')
  queue.dispose()
  expect(telemetry.mock.calls.map(([event]) => event)).toEqual(['started', 'succeeded', 'started', 'failed', 'started', 'succeeded'].map(outcome => ({ feature: 'attachment', outcome, detail: 'file' })))
  vi.unstubAllGlobals()
})
it('late uploads cannot inject removed attachments or cross into another session', async () => {
  let settle!: (result: { path: string }) => void
  const first = draft(), second = draft()
  const queue = new FileAttachmentQueue(first, () => new Promise(resolve => { settle = resolve }))
  queue.add([new File(['x'], 'x.bin')])
  queue.remove(queue.snapshot()[0]!.id)
  settle({ path: './.dsh-attachments/owner/file/x.bin' })
  await Promise.resolve(); await Promise.resolve()
  expect(first.read()).toBe('keep my draft'); expect(second.read()).toBe('keep my draft')
  queue.dispose()
})
it('restores removable durable references and escapes special filenames', () => {
  const input = draft(), reference = attachmentReference('a[b]#.pdf', './.dsh-attachments/s/f/a[b]#.pdf')
  expect(reference).toContain('%23')
  const plain = attachmentReference('report.pdf', './.dsh-attachments/s/f/report.pdf')
  input.insert(plain)
  const queue = new FileAttachmentQueue(input, vi.fn())
  expect(queue.snapshot()).toHaveLength(1)
  queue.remove(queue.snapshot()[0]!.id)
  expect(input.read()).not.toContain('.dsh-attachments')
  queue.dispose()
})

it('rechecks restored references and keeps missing files visibly failed', async () => {
  const input = draft()
  input.insert(attachmentReference('lost.pdf', './.dsh-attachments/s/f/lost.pdf'))
  const upload = vi.fn()
  const queue = new FileAttachmentQueue(input, upload, async () => false)
  expect(queue.snapshot()[0]?.state).toBe('pending')
  await vi.waitFor(() => expect(queue.snapshot()[0]?.error).toBe('reference-missing'))
  expect(upload).not.toHaveBeenCalled()
  expect(input.read()).toContain('lost.pdf')
  queue.dispose()
})

it('detects references restored after mount and releases guards when the reference is removed', async () => {
  const input = draft(), check = vi.fn(async () => false)
  const queue = new FileAttachmentQueue(input, vi.fn(), check)
  const reference = attachmentReference('late.pdf', './.dsh-attachments/old/file/late.pdf')
  expect(queue.snapshot()).toHaveLength(0)
  input.insert(reference)
  expect(queue.snapshot()).toHaveLength(1)
  await vi.waitFor(() => expect(queue.snapshot()[0]?.state).toBe('failed'))
  expect(check).toHaveBeenCalledExactlyOnceWith('./.dsh-attachments/old/file/late.pdf')
  input.remove(reference)
  expect(queue.snapshot()).toHaveLength(0)
  queue.dispose()
})

it('includes a local excerpt only after explicit selection and restores path mode across remounts', async () => {
  const input = draft()
  const path = './.dsh-attachments/owner/file/report.docx'
  const upload = vi.fn(async () => ({ path }))
  const extract = vi.fn(async () => '预算\nScope total')
  const queue = new FileAttachmentQueue(input, upload, undefined, extract)
  queue.add([new File(['docx'], 'report.docx')])
  await vi.waitFor(() => expect(queue.snapshot()[0]?.state).toBe('ready'))
  expect(input.read()).toContain(path)
  expect(extract).not.toHaveBeenCalled()
  await queue.useSummary(queue.snapshot()[0]!.id)
  expect(input.read()).toContain('> 预算\n> Scope total')
  queue.dispose()

  const remounted = new FileAttachmentQueue(input, upload, undefined, extract)
  const entry = remounted.snapshot()[0]!
  expect(entry.summaryState).toBe('ready')
  remounted.useReference(entry.id)
  expect(input.read()).toContain(path)
  expect(input.read()).not.toContain('Scope total')
  remounted.dispose()
})

it.each(['reference', 'remove'])('takes the edited document excerpt out of the draft on %s', async action => {
  const input = draft()
  const reference = attachmentReference('notes.pdf', './.dsh-attachments/owner/file/notes.pdf')
  input.insert(reference)
  const queue = new FileAttachmentQueue(input, vi.fn(), undefined, async () => 'First sentence.\nSecond sentence.')
  const id = queue.snapshot()[0]!.id
  try {
    await queue.useSummary(id)
    expect(input.replace('First sentence.', 'Edited excerpt.')).toBe(true)
    input.insert('User text outside the excerpt.')
    if (action === 'remove') queue.remove(id)
    else queue.useReference(id)
    expect(input.read()).not.toContain('Edited excerpt.')
    expect(input.read()).not.toContain('Second sentence.')
    expect(input.read()).toContain('User text outside the excerpt.')
    expect(input.read().includes(reference)).toBe(action === 'reference')
    expect(queue.snapshot().some(entry => entry.summaryState === 'ready')).toBe(false)
    queue.dispose()
    const reopened = new FileAttachmentQueue(input, vi.fn())
    try { expect(reopened.snapshot()).toHaveLength(action === 'reference' ? 1 : 0) } finally { reopened.dispose() }
  } finally { queue.dispose() }
})

it('does not pair a broken excerpt with the closing marker of the next attachment after reopening', async () => {
  const input = draft()
  const first = attachmentReference('one.pdf', './.dsh-attachments/owner/one/one.pdf')
  const second = attachmentReference('two.pdf', './.dsh-attachments/owner/two/two.pdf')
  input.insert(first)
  input.insert(second)
  const queue = new FileAttachmentQueue(input, vi.fn(), undefined, async path => path.endsWith('one.pdf') ? 'first excerpt' : 'second excerpt')
  await queue.useSummary(queue.snapshot()[0]!.id)
  await queue.useSummary(queue.snapshot()[1]!.id)
  queue.dispose()
  expect(input.replace('\n<!-- /dsh-document-excerpt -->', '')).toBe(true)
  const reopened = new FileAttachmentQueue(input, vi.fn())
  try {
    reopened.remove(reopened.snapshot()[0]!.id)
    expect(input.read()).toContain(second)
    expect(input.read()).toContain('second excerpt')
    expect(input.read()).toContain('first excerpt')
  } finally { reopened.dispose() }
})

it('keeps an attachment link quoted inside a document excerpt out of the reopened attachment list', async () => {
  const input = draft()
  const reference = attachmentReference('notes.pdf', './.dsh-attachments/owner/file/notes.pdf')
  const quoted = attachmentReference('old.pdf', './.dsh-attachments/owner/archived/old.pdf')
  input.insert(reference)
  const queue = new FileAttachmentQueue(input, vi.fn(), undefined, async () => 'Earlier document: ' + quoted)
  await queue.useSummary(queue.snapshot()[0]!.id)
  queue.dispose()
  const check = vi.fn(async () => true)
  const reopened = new FileAttachmentQueue(input, vi.fn(), check)
  try {
    expect(reopened.snapshot().map(entry => entry.name)).toEqual(['notes.pdf'])
    expect(check).toHaveBeenCalledExactlyOnceWith('./.dsh-attachments/owner/file/notes.pdf')
    expect(input.read()).toContain(quoted)
  } finally { reopened.dispose() }
})

it.each([
  ['Compare [draft totals', 'notes.pdf'],
  ['Keep [unfinished](<./.dsh-attachments/broken', 'notes.pdf'],
  ['Compare ]draft] and [new amount', 'year [Q1] [final]#.pdf'],
  [String.raw`Look at \[draft notes`, 'partial[name.pdf'],
  [String.raw`Keep C:\logs and [unclosed \\`, 'end]name.pdf'],
])('removing the dropped file preserves the complete draft %s', async (prefix, name) => {
  const input = draft(prefix)
  const path = './.dsh-attachments/owner/file/' + name
  const queue = new FileAttachmentQueue(input, async () => ({ path }))
  try {
    queue.add([new File(['pdf'], name)])
    await vi.waitFor(() => expect(queue.snapshot()[0]?.state).toBe('ready'))
    const [entry] = queue.snapshot()
    const attached = input.read()
    queue.remove(entry!.id)
    expect(input.read()).toBe(prefix + ' ')
    expect(entry!.name).toBe(name)
    expect(attached).toBe(insertPathIntoDraft(prefix, attachmentReference(name, path)))
    expect(queue.snapshot()).toHaveLength(0)
    const saved = draft(attached)
    const reopened = new FileAttachmentQueue(saved, vi.fn())
    try {
      expect(reopened.snapshot().map(item => item.name)).toEqual([name])
      reopened.remove(reopened.snapshot()[0]!.id)
      expect(saved.read()).toBe(prefix + ' ')
    } finally { reopened.dispose() }
  } finally { queue.dispose() }
})

it('restores only unescaped link openers and decodes escaped filename characters', () => {
  const name = String.raw`old\path[Q1].pdf`
  const reference = attachmentReference(name, './.dsh-attachments/owner/file/old.pdf')
  for (const count of [1, 2, 3, 4]) {
    const prefix = '\\'.repeat(count)
    const input = draft(prefix + reference)
    const queue = new FileAttachmentQueue(input, vi.fn())
    try {
      if (count % 2) {
        expect(queue.snapshot()).toHaveLength(0)
        expect(input.read()).toBe(prefix + reference)
      } else {
        expect(queue.snapshot().map(item => item.name)).toEqual([name])
        queue.remove(queue.snapshot()[0]!.id)
        expect(input.read()).toBe(prefix)
      }
    } finally { queue.dispose() }
  }
})

it('switches and removes a real reference without altering an identical escaped example earlier in the draft', async () => {
  const reference = attachmentReference('notes.pdf', './.dsh-attachments/owner/file/notes.pdf')
  const example = 'Literal \\' + reference
  const input = draft(example)
  input.insert(reference)
  const queue = new FileAttachmentQueue(input, vi.fn(), undefined, async () => 'private excerpt')
  try {
    const [entry] = queue.snapshot()
    expect(queue.snapshot()).toHaveLength(1)
    await queue.useSummary(entry!.id)
    expect(input.read()).toContain(example + ' ' + reference + '\n\n<!-- dsh-document-excerpt -->')
    queue.useReference(entry!.id)
    expect(input.read()).toBe(example + ' ' + reference)
    queue.remove(entry!.id)
    expect(input.read()).toBe(example + ' ')
    expect(queue.snapshot()).toHaveLength(0)
  } finally { queue.dispose() }
})
