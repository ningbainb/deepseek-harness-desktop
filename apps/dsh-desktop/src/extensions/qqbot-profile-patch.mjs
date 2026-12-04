import { join } from 'node:path'
import { isMap } from 'yaml'
import { runOrderedFileTransaction, writeFileAtomic } from '../atomic-write-adapter.mjs'
import { joinPatchFragments, managedPatchBounds, parseManagedPatch, reconcileManagedPatch, renderManagedPatch } from '../managed-profile-patch.mjs'
import { readFileIfPresent } from '../read-file-if-present.mjs'

export const QQBOT_PATCH_START = '# --- dsh-desktop qqbot (auto-generated; do not edit) ---'
export const QQBOT_PATCH_END = '# --- end dsh-desktop qqbot ---'

export function qqBotPatchSection(enabled) {
  return `${QQBOT_PATCH_START}\n- id: im-qqbot\n  disabled: ${enabled ? 'false' : 'true'}\n${QQBOT_PATCH_END}\n`
}

export function mergeQqBotPatch(existing = '', enabled = false) {
  const { managed, remainder } = reconcileManagedPatch(existing, qqBotPatchSection(enabled), QQBOT_PATCH_START, QQBOT_PATCH_END)
  const { bodyStart, bodyEnd } = managedPatchBounds(managed, QQBOT_PATCH_START, QQBOT_PATCH_END)
  const document = parseManagedPatch(managed.slice(bodyStart, bodyEnd))
  document.contents.items.find(row => row.get('id') === 'im-qqbot').set('disabled', !enabled)
  return joinPatchFragments(remainder, renderManagedPatch(document, QQBOT_PATCH_START, QQBOT_PATCH_END))
}

export function readQqBotPatchEnabled(content = '') {
  const source = String(content)
  const bounds = managedPatchBounds(source, QQBOT_PATCH_START, QQBOT_PATCH_END)
  if (bounds === undefined) return undefined
  const section = parseManagedPatch(source.slice(bounds.bodyStart, bounds.bodyEnd))
  const states = (section.contents?.items ?? []).filter(row => isMap(row) && row.get('id') === 'im-qqbot')
  if (states.length !== 1 || typeof states[0].get('disabled') !== 'boolean') {
    throw new Error('QQ Bot managed patch section has no unambiguous disabled state')
  }
  return !states[0].get('disabled')
}

export async function setQqBotProfileEnabled({ profileDir, enabled }) {
  if (typeof profileDir !== 'string' || profileDir.length === 0) throw new TypeError('profileDir is required')
  return runOrderedFileTransaction(join(profileDir, 'cordis.patch.yml'), async patchPath => {
    const existing = await readFileIfPresent(patchPath, 'utf8') ?? ''
    const next = mergeQqBotPatch(existing, Boolean(enabled))
    if (next === existing) return false
    await writeFileAtomic(patchPath, next, { mode: 0o600 })
    return true
  })
}
