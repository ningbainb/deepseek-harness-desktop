import { once } from 'node:events'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { EpubEvaluationBook } from '../../src/core/skill-epub-evaluation.ts'

interface Entry { path: string; bytes?: Uint8Array }
type Work = { kind: 'epub'; book: EpubEvaluationBook; name: string }
  | { kind: 'unzip'; bytes: Uint8Array; encoding: 'auto' }

/** Run the actual Utility Kit codec without a model or workspace. */
export function realEpubPreview() {
  const manifest = createRequire(import.meta.url).resolve('@ningbainb/dsh-utility-kit/package.json')
  const worker = new Worker(join(dirname(manifest), 'src', 'parse-worker.ts'), { execArgv: [], env: {} })
  async function run(work: Work, signal: AbortSignal): Promise<Entry[]> {
    signal.throwIfAborted()
    const reply = once(worker, 'message', { signal })
    worker.postMessage(work)
    const [result] = await reply as [{ files: Entry[] } | { error: string }]
    if ('error' in result) throw new Error(result.error)
    return result.files
  }
  return {
    async generate(book: EpubEvaluationBook, filename: string | undefined, signal: AbortSignal) {
      const [entry] = await run({ kind: 'epub', name: filename ?? 'book.epub', book }, signal)
      if (!entry?.bytes) throw new Error('Missing Utility Kit EPUB bytes')
      return entry.bytes
    },
    unpack(bytes: Uint8Array, signal: AbortSignal) { return run({ kind: 'unzip', bytes, encoding: 'auto' }, signal) },
    dispose() { return worker.terminate() },
  }
}
