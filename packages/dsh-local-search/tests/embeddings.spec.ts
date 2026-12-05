import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import type { SearchDocument } from '../src/core/search.ts'
import { Embeddings } from '../src/host/embeddings.ts'

test('loads the local engine from the managed Desktop Profile', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-local-engine-'))
  const installFixture = async (profile: string, value: number) => {
    const root = join(home, 'profiles', profile, 'node_modules', '@huggingface', 'transformers')
    await mkdir(root, { recursive: true })
    await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module', exports: './index.mjs' }))
    await writeFile(join(root, 'index.mjs'), `export const pipeline = () => () => ({ tolist: () => [[${value}]] })\n`)
  }
  const options = { mode: 'local-onnx', modelPath: join(home, 'model') } as const

  try {
    await installFixture('custom', 11)
    vi.stubEnv('DSH_PROFILE', 'custom')
    expect(await new Embeddings(home, options).query('fixture')).toBeUndefined()
    await installFixture('desktop', 27)
    expect(await new Embeddings(home, options).query('fixture')).toEqual([27])
  } finally {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})

test('rechecks access for every remote embedding batch', async () => {
  let allowed = true
  const request = vi.fn(async (_url: URL, init: RequestInit) => {
    const { input } = JSON.parse(String(init.body)) as { input: string[] }
    allowed = false
    return Response.json({ data: input.map((_, index) => ({ index, embedding: [1, 2] })) })
  })
  vi.stubGlobal('fetch', request)
  try {
    const embeddings = new Embeddings('unused', { mode: 'api', baseUrl: 'https://embedding.example/v1', model: 'fixture' })
    const documents: SearchDocument[] = Array.from({ length: 13 }, (_, id) => ({
      id: String(id), title: 'fixture', scope: 'global', text: 'fixture content', updatedAt: 1,
    }))
    const indexed = await embeddings.documents(documents, () => allowed)
    expect(indexed).toHaveLength(13)
    expect(request).toHaveBeenCalledTimes(1)
    expect(indexed.at(-1)?.vector).toBeUndefined()
  } finally {
    vi.unstubAllGlobals()
  }
})

test('indexes beyond 512 results in individually admitted, quantized batches', async () => {
  const request = vi.fn(async (_url: URL, init: RequestInit) => {
    const { input } = JSON.parse(String(init.body)) as { input: string[] }
    expect(input.length).toBeLessThanOrEqual(12)
    return Response.json({ data: input.map((_, index) => ({ index, embedding: [1, 2] })) })
  })
  vi.stubGlobal('fetch', request)
  try {
    const embeddings = new Embeddings('unused', { mode: 'api', baseUrl: 'https://embedding.example/v1', model: 'fixture' })
    const documents: SearchDocument[] = Array.from({ length: 517 }, (_, id) => ({
      id: String(id), title: 'fixture', scope: 'global', text: 'fixture content', updatedAt: 1,
    }))
    const received = await embeddings.documents(documents, () => true)
    expect(received).toHaveLength(517)
    expect(received.at(-1)?.vector).toBeInstanceOf(Int8Array)
    expect(request).toHaveBeenCalledTimes(44)
  } finally { vi.unstubAllGlobals() }
})
