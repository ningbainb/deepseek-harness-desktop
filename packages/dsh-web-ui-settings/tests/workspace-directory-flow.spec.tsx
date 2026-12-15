import { afterEach, expect, it, vi } from 'vitest'
import { SlotCore } from './settings-sdk-adapter.ts'
import type { PropsRenderSlots } from '../src/client/settings-sdk-adapter.ts'
import { installWorkspaceDirectoryFlow } from '../src/client/WorkspaceDirectoryFlow.tsx'

const holes = [
  'sidebar.workspaces.directoryFlow',
  'conversation.hero.workspace.directoryFlow',
  'workspace.picker.directoryFlow',
] as const

function fixture(scheduled = true) {
  const core = new SlotCore()
  core.register({ name: 'root', children: {
    'sidebar.workspaces.directoryFlow': { kind: 'single', scope: 'root' },
    'conversation.hero.workspace.directoryFlow': { kind: 'single', scope: 'root' },
    'workspace.picker.directoryFlow': { kind: 'single', scope: 'root' },
  } }, ({ renderSlot }: PropsRenderSlots<typeof holes[number]>) => holes.map(name =>
    renderSlot(name, { open: false, busy: false, onPicked: vi.fn(), onCancel: vi.fn(), onError: vi.fn() })))
  const slots = {
    inject: (_name: string, mount: () => () => void) => mount(),
    register: core.register.bind(core),
    snapshot: core.snapshot.bind(core),
  }
  const plugins = scheduled ? [{ id: '@deepseek-ai/dsh-client-ui-directory-picker-browse' }] : []
  const install = () => {
    const disposers = [...installWorkspaceDirectoryFlow({ slots, get: () => ({ manifest: { plugins } }) } as never)]
    return () => { for (const dispose of disposers.reverse()) dispose() }
  }
  return { core, install }
}

afterEach(() => vi.unstubAllGlobals())

it('restores the official desktop actions and forwards only the requesting picker to the browser factory', () => {
  const { core, install } = fixture()
  const dispose = install()
  const pickProjectDirectory = vi.fn()
  vi.stubGlobal('dshDesktop', { pickProjectDirectory })
  for (const name of holes) {
    const owner = { open: true, busy: false, onPicked: vi.fn(), onCancel: vi.fn(), onError: vi.fn() }
    const renderFactorySlot = vi.fn(() => null)
    const entries = core.entriesOfSlot(name)
    expect(entries).toHaveLength(1)
    const render = entries[0]!.component as (props: typeof owner & { renderFactorySlot: typeof renderFactorySlot }) => unknown
    render({ ...owner, renderFactorySlot })
    expect(renderFactorySlot).toHaveBeenCalledExactlyOnceWith('directory.browser.web', owner, { fallback: null })
    expect(owner.onPicked).not.toHaveBeenCalled()
    expect(owner.onCancel).not.toHaveBeenCalled()
    expect(owner.onError).not.toHaveBeenCalled()
  }
  expect(pickProjectDirectory).not.toHaveBeenCalled()
  dispose()
  for (const name of holes) expect(core.entries(name)).toHaveLength(0)
})

it('leaves the host in charge of advertised backends, including a revoked native picker', () => {
  const { core, install } = fixture()
  for (const kind of ['native', 'browse']) {
    vi.stubGlobal('__DSH_DIRECTORY_PICKER_BACKEND__', { kind })
    const dispose = install()
    for (const name of holes) expect(core.entries(name)).toHaveLength(0)
    dispose()
  }
})

it('stays absent without a browser provider and yields to a new official slot occupant', () => {
  const { core, install } = fixture(false)
  const empty = install()
  for (const name of holes) expect(core.entries(name)).toHaveLength(0)
  empty()
  const removeFactory = core.registerFactory({ name: 'directory.browser.web', scope: 'root',
    inject: () => ({ listDirectory: vi.fn(), createDirectory: vi.fn(), t: vi.fn() }),
  }, () => null)
  const dispose = install()
  const name = 'sidebar.workspaces.directoryFlow'
  expect(core.entriesOfSlot(name)).toHaveLength(1)
  const official = () => null
  const remove = core.register({ name }, official)
  expect(core.entriesOfSlot(name)[0]?.component).toBe(official)
  dispose()
  expect(core.entriesOfSlot(name)[0]?.component).toBe(official)
  remove()
  removeFactory()
})
