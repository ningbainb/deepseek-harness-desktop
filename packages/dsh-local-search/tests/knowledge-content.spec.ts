import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import type { AccessScope } from '@ningbainb/dsh-user-scope'
import { chunkMarkdown } from '../src/core/chunks.ts'
import { digest } from '../src/host/index-store.ts'
import { documentSourceRevision, sourceKey } from '../src/host/knowledge-database.ts'
import { LocalSearchService } from '../src/host/service.ts'
import { WorkerPrincipalIndex } from '../src/host/worker-index.ts'

test('keeps each otherwise unrepresented leaf of a Markdown outline', () => {
  expect(chunkMarkdown('# Handbook\n## Planning\n## Delivery\n### Handover\n')).toEqual([
    { headings: ['Handbook', 'Planning'], text: 'Planning' },
    { headings: ['Handbook', 'Delivery', 'Handover'], text: 'Handover' },
  ])
  expect(chunkMarkdown('   \n')).toEqual([])
})

test('preserves literal trailing hashes in Markdown heading titles', () => {
  expect(chunkMarkdown('# C#\n## F# ###\nCompiler')).toEqual([
    { headings: ['C#', 'F#'], text: 'Compiler' },
  ])
})

async function knowledgeFixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-search-outline-'))
  const workspace = join(root, 'project')
  await mkdir(workspace)
  const scope = { principalId: 'alpha', source: 'desktop' } as AccessScope
  const agent = { session: { id: 'session', header: {} } } as never
  const service = new LocalSearchService(root, {
    desktopScope: () => scope, currentScope: () => scope, canAccess: () => ({ allowed: true }), ready: async () => {},
    snapshot: () => ({ sessions: [{ sessionId: 'session', workspaceId: 'workspace', createdByPrincipalId: 'alpha' }] }),
  } as never, { listSessions: async () => [] } as never,
  { list: () => [{ id: 'workspace', path: workspace, sessionIds: ['session'] }] } as never)
  return { root, workspace, scope, agent, service, async close() {
    await service.dispose()
    await rm(root, { recursive: true, force: true })
  } }
}

test('recovers imported outline documents from the previous empty derived index on startup', async () => {
  const f = await knowledgeFixture()
  try {
    const source = { workspaceId: 'workspace', path: 'Outline.docx', kind: 'document' as const,
      markdown: '# Handbook\n## Inventory', updatedAt: 42 }
    const seed = new WorkerPrincipalIndex(f.root, f.scope.principalId)
    try {
      await seed.changeKnowledge('save', source)
      const oldPrefix = 'knowledge-v2:' + digest(JSON.stringify(['document', f.workspace, digest('{"mode":"off"}')])) + ':'
      await seed.replace('knowledge', sourceKey(source), oldPrefix + documentSourceRevision(source), [])
    } finally { await seed.close() }
    const hits = await f.service.searchKnowledge(f.agent, 'Inventory')
    expect(hits).toMatchObject([{ title: 'Inventory', path: 'Outline.docx', excerpt: 'Inventory' }])
    expect(await f.service.readKnowledge(f.agent, hits[0]!.id)).toMatchObject({ headings: ['Handbook', 'Inventory'], text: 'Inventory' })
  } finally { await f.close() }
})

test('shows a matching full query in the excerpt even when one term appears much earlier', async () => {
  const f = await knowledgeFixture()
  try {
    await writeFile(join(f.workspace, 'notes.md'), 'Shipment status is pending. ' + 'More notes. '.repeat(65) + ' Shipment manifest approved.')
    await f.service.changePath(f.scope, 'workspace', 'notes.md', 'add')
    const hits = await f.service.searchKnowledge(f.agent, 'shipment manifest')
    expect(hits).toHaveLength(1)
    expect(hits[0]!.excerpt).toContain('Shipment manifest approved.')
  } finally { await f.close() }
})
