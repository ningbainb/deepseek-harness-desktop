import type { Context, PropsRuntime, RenderFactorySlot } from './settings-sdk-adapter.ts'

const directorySlots = [
  'sidebar.workspaces.directoryFlow',
  'conversation.hero.workspace.directoryFlow',
  'workspace.picker.directoryFlow',
] as const

type FlowProps = PropsRuntime<'sidebar.workspaces.directoryFlow'> & {
  renderFactorySlot: RenderFactorySlot
}

/** The workspace owner adopts the chosen directory in the requesting workspace picker. */
function WorkspaceDirectoryFlow({ open, busy, onPicked, onCancel, onError, renderFactorySlot }: FlowProps) {
  return renderFactorySlot('directory.browser.web', { open, busy, onPicked, onCancel, onError }, { fallback: null })
}

/**
 * Desktop composes the browse backend directly. RC1 exposes its UI as a factory
 * and only shows the native Add workspace actions when these slots are occupied.
 * An adaptive host owns its own choice, including access-based withdrawal.
 */
export function* installWorkspaceDirectoryFlow(ctx: Context) {
  if (Reflect.has(globalThis, '__DSH_DIRECTORY_PICKER_BACKEND__')) return
  const slots = ctx.slots
  // Client entries may activate in either order during initial composition.
  const scheduled = ctx.get('modules')?.manifest.plugins.some(({ id }: { id: string }) =>
    id === '@deepseek-ai/dsh-client-ui-directory-picker-browse')
  if (!scheduled && !slots.snapshot('factory:directory.browser.web').length) return
  for (const name of directorySlots) {
    // Lower numbers win in RC1, so a host's own provider takes precedence.
    yield slots.inject(name, () => slots.register({ name, priority: 100 }, WorkspaceDirectoryFlow))
  }
}
