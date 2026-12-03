import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type {} from '../src/client/index.ts'
import type { Checkpoint } from '../src/core/protocol.ts'
import { CheckpointSessionCount, CheckpointSessionSection } from '../src/client/CheckpointSessionSection.tsx'
import { CheckpointDialog } from '../src/client/CheckpointDialog.tsx'
import { useSessionCheckpoints } from '../src/client/timeline.ts'

vi.mock('../src/client/timeline.ts', () => ({ useSessionCheckpoints: vi.fn() }))

const beforeRestore: Checkpoint = {
  sessionId: 'session', checkpointId: 'undo', source: 'pre-restore', timestamp: 200,
  treeHash: 'saved-tree', commitHash: 'saved-commit', skippedLargeFiles: [],
  stats: { filesChanged: 0, insertions: 0, deletions: 0 },
}

afterEach(() => vi.unstubAllGlobals())

it('lists and counts the saved pre-restore state after reopening a session with no retained turn', () => {
  vi.stubGlobal('window', {})
  const checkpoints = [beforeRestore]
  vi.mocked(useSessionCheckpoints).mockReturnValue({ checkpoints, timeline: {
    list: () => checkpoints, at: () => undefined, subscribe: () => () => {}, observe() {}, refresh() {},
  } })
  const sessionId = beforeRestore.sessionId
  const section = renderToStaticMarkup(createElement(CheckpointSessionSection, { sessionId, t: key => key, useSessions: select => select({}) }))
  expect(section).toContain('undoCheckpoint')
  expect(section).not.toContain('filesShort')
  expect(renderToStaticMarkup(createElement(CheckpointSessionCount, { sessionId }))).toMatch(/>1<\/span>/u)
})

it('opens the saved undo snapshot against the current workspace when viewing its changes', () => {
  vi.stubGlobal('window', {})
  const dialog = renderToStaticMarkup(createElement(CheckpointDialog, {
    initial: beforeRestore, initialComparison: 'parent', sessionId: beforeRestore.sessionId,
    timeline: [beforeRestore], close() {}, refresh() {}, t: key => key,
  }))
  const workingButton = dialog.match(/<button\b[^>]* data-checkpoint-compare="working"[^>]*>/u)?.[0]
  expect(workingButton).toContain('aria-pressed="true"')
})
