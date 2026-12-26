/** @vitest-environment jsdom */
import type { ComponentProps } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { WorkspaceListScope } from '../src/client/WorkspaceListScope.tsx'

afterEach(() => { cleanup(); localStorage.clear() })

function sidebar(count: number, protect = false, attention = false) {
  const items = Array.from({ length: count }, (_, i) => ({ workspaceId: 'w' + i, sessionIds: ['s' + i] }))
  const catalog = { phase: 'ready', projectionsBySession: attention ? {
    s0: { values: { subagentCatalog: [{ id: 'child' }] } },
    s3: { values: { subagentCatalog: [{ id: 'other-child' }] } },
  } : {}, byId: Object.fromEntries(items.map((_, i) => ['s' + i, {
    id: 's' + i, updatedAt: i + 1, running: protect && i === 0, retainedBy: { mainView: i === 2 ? 1 : 0 },
  }])) }
  const registry = { phase: 'ready', items, pinnedSessionIds: protect ? ['s1'] : [], archivedSessionIds: [] }
  const statuses = new Map<string, object>()
  if (attention) {
    statuses.set('child', { running: true })
    statuses.set('s1', { pendingInteraction: { kind: 'approval' } })
    catalog.byId['other-child'] = { id: 'other-child', updatedAt: 5, running: true, retainedBy: { mainView: 0 } }
  }
  const select = (state: unknown) => (read: (value: unknown) => unknown) => read(state)
  const props = { t: (key: string) => key,
    useWorkspaces: select(registry), useSessions: select(catalog), useSessionStatus: select(statuses) }
  const view = (mode: 'groups' | 'nested' | 'search' | 'flat', show = true) => (
    <section data-slot="sidebar.workspaces">
      <header data-sidebar-workspace-header="">{show && <WorkspaceListScope {...(props as unknown as ComponentProps<typeof WorkspaceListScope>)} />}</header>
      <div data-sidebar-list-area="">
        {mode === 'search' ? <div role="list">found</div> : (
          <div role="tree" key={mode}>
            {items.slice(mode === 'nested' ? 1 : 0).map(({ workspaceId }) => <div key={workspaceId}>
              <span><div role="treeitem" data-row-key={(mode === 'flat' ? 'session:' : 'workspace:') + workspaceId}>{workspaceId}</div></span>
            </div>)}
          </div>
        )}
      </div>
    </section>
  )
  const { rerender } = render(view('groups'))
  return { update: (mode: Parameters<typeof view>[0], show = true) => rerender(view(mode, show)), items }
}

const folded = () => [...document.querySelectorAll('[data-dsh-project-folded]')].map(group => group.textContent)

it('folds older groups without changing native order, keeps the current project, and remembers an explicit choice', () => {
  const { update, items } = sidebar(9)
  expect(folded()).toEqual(['w0', 'w1', 'w3', 'w4'])
  const button = screen.getByRole('button')
  expect(button.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(button)
  expect(folded()).toEqual([])
  expect(button.getAttribute('aria-expanded')).toBe('true')
  update('groups', false)
  update('groups')
  expect(folded()).toEqual([])
  fireEvent.click(screen.getByRole('button'))
  expect(folded()).toEqual(['w0', 'w1', 'w3', 'w4'])
  update('groups', false)
  expect(folded()).toEqual([])
  expect(screen.getAllByRole('treeitem').map(item => item.textContent)).toEqual(items.map(item => item.workspaceId))
})

it('keeps running and pinned projects as well as the current and recent five', () => {
  sidebar(9, true)
  expect(folded()).toEqual(['w3', 'w4'])
})

it('keeps the workspace of a background child and a pending approval visible even if the parent is idle', () => {
  sidebar(9, false, true)
  expect(folded()).toEqual(['w4'])
})

it('leaves a short list alone', () => {
  sidebar(5)
  expect(screen.queryByRole('button')).toBeNull()
  expect(folded()).toEqual([])
})

it('restores native search, flat and nested layouts, then reapplies the filter when the list remounts', async () => {
  const { update } = sidebar(9)
  expect(folded()).toHaveLength(4)
  for (const mode of ['flat', 'nested', 'search'] as const) {
    update(mode)
    await waitFor(() => expect(screen.queryByRole('button')).toBeNull())
    expect(folded()).toEqual([])
    update('groups')
    await waitFor(() => expect(folded()).toHaveLength(4))
    expect(screen.getByRole('button').getAttribute('aria-expanded')).toBe('false')
  }
})
