import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { isMap, isScalar } from 'yaml'
import { runOrderedFileTransaction, writeFileAtomic } from '../atomic-write-adapter.mjs'
import { joinPatchFragments, managedPatchBounds, parseManagedPatch, reconcileManagedPatch, renderManagedPatch, somePatchAliasBinding } from '../managed-profile-patch.mjs'
import { RestoreProfileConflict } from '../profile-files.mjs'
import { readFileIfPresent } from '../read-file-if-present.mjs'

export const QQBOT_PATCH_START = '# --- dsh-desktop qqbot (auto-generated; do not edit) ---'
export const QQBOT_PATCH_END = '# --- end dsh-desktop qqbot ---'

export function qqBotPatchSection(enabled) {
  return `${QQBOT_PATCH_START}\n- id: im-qqbot\n  disabled: ${enabled ? 'false' : 'true'}\n${QQBOT_PATCH_END}\n`
}

export function mergeQqBotPatch(existing = '', enabled = false) {
  const source = String(existing)
  const bounds = qqBotSectionBounds(source)
  if (hasExternalAlias(source, bounds)) {
    // Moving an anchored block below readers can change their data or make the
    // file unreadable. Keep the block and all other YAML bytes in place.
    parseManagedPatch(source)
    const disabled = qqBotDisabledNode(parseManagedPatch(source.slice(bounds.bodyStart, bounds.bodyEnd)))
    if (disabled.value === !enabled) return source
    const start = bounds.bodyStart + disabled.range[0]
    const end = bounds.bodyStart + disabled.range[1]
    // An alias inside the section can also feed a cross-section reader through another anchor.
    if (somePatchAliasBinding(source, (_alias, targetStart, targetEnd) =>
      targetStart <= start && targetEnd >= end)) {
      throw new RestoreProfileConflict('QQ Bot disabled flag is shared by another patch row')
    }
    return source.slice(0, start) + String(!enabled) + source.slice(end)
  }
  const { managed, remainder } = reconcileManagedPatch(source, qqBotPatchSection(enabled), QQBOT_PATCH_START, QQBOT_PATCH_END)
  const { bodyStart, bodyEnd } = managedPatchBounds(managed, QQBOT_PATCH_START, QQBOT_PATCH_END)
  const document = parseManagedPatch(managed.slice(bodyStart, bodyEnd))
  document.contents.items.find(row => row.get('id') === 'im-qqbot').set('disabled', !enabled)
  return joinPatchFragments(remainder, renderManagedPatch(document, QQBOT_PATCH_START, QQBOT_PATCH_END))
}

function qqBotSectionBounds(source) {
  return managedPatchBounds(source, QQBOT_PATCH_START, QQBOT_PATCH_END)
}

function qqBotDisabledNode(document) {
  const states = (document.contents?.items ?? []).filter(row => isMap(row) && row.get('id') === 'im-qqbot')
  const disabled = states.length === 1 ? states[0].get('disabled', true) : undefined
  if (isScalar(disabled) && typeof disabled.value === 'boolean') return disabled
  throw new Error('QQ Bot managed patch section has no unambiguous disabled state')
}

export function readQqBotPatchEnabled(content = '') {
  const source = String(content)
  const bounds = qqBotSectionBounds(source)
  if (bounds === undefined) return undefined
  return !qqBotDisabledNode(parseManagedPatch(source.slice(bounds.bodyStart, bounds.bodyEnd))).value
}

function splitQqBotSection(source) {
  const bounds = qqBotSectionBounds(source)
  if (!bounds) return { prefix: source, section: '', suffix: '' }
  return {
    prefix: source.slice(0, bounds.start),
    section: source.slice(bounds.start, bounds.after),
    suffix: source.slice(bounds.after),
    bounds,
  }
}

function hasExternalAlias(source, bounds) {
  if (!bounds) return false
  const inside = offset => offset >= bounds.start && offset < bounds.after
  return somePatchAliasBinding(source, (alias, target) => inside(alias) !== inside(target))
}

function restoreQqBotSection(original, published, current) {
  const conflict = new RestoreProfileConflict('QQ Bot profile patch changed after activation')
  try {
    const before = splitQqBotSection(original)
    const written = splitQqBotSection(published)
    const latest = splitQqBotSection(current)
    const oldOutside = before.prefix + before.suffix
    const newOutside = written.prefix + written.suffix
    const removedBom = before.section && oldOutside.startsWith('\uFEFF') && !newOutside.startsWith('\uFEFF')
    const expected = removedBom ? oldOutside.slice(1) : oldOutside
    const separatorOnly = !expected.endsWith('\n') && newOutside === expected + '\n'
    if (latest.section !== written.section || (newOutside !== expected && !separatorOnly)
      || hasExternalAlias(current, latest.bounds)) throw conflict

    let { prefix, suffix } = latest
    const oldPrefix = removedBom ? before.prefix.slice(1) : before.prefix
    if (before.section && oldPrefix !== written.prefix) {
      const outside = prefix + suffix
      const prefixEnd = outside.startsWith(oldPrefix) ? oldPrefix.length : undefined
      const suffixStart = before.suffix && outside.endsWith(before.suffix) ? outside.length - before.suffix.length : undefined
      // If new rows lie between two matching boundaries, their priority
      // relative to the old QQ block cannot be inferred.
      if (oldPrefix && prefixEnd !== undefined && suffixStart !== undefined && prefixEnd !== suffixStart) throw conflict
      const position = prefixEnd ?? suffixStart
      if (position === undefined) throw conflict
      prefix = outside.slice(0, position)
      suffix = outside.slice(position)
    }

    let next = prefix + joinPatchFragments(before.section, suffix)
    if (removedBom && !next.startsWith('\uFEFF')) next = '\uFEFF' + next
    parseManagedPatch(next)
    if (hasExternalAlias(next, qqBotSectionBounds(next))) throw conflict
    return next
  } catch {
    throw conflict
  }
}

/** Publish the QQ state and return a rollback scoped to that publication. */
export async function applyQqBotProfileEnabled({ profileDir, enabled }) {
  if (typeof profileDir !== 'string' || profileDir.length === 0) throw new TypeError('profileDir is required')
  const target = join(profileDir, 'cordis.patch.yml')
  let rollback
  try {
    return await runOrderedFileTransaction(target, async patchPath => {
      const previous = await readFileIfPresent(patchPath)
      const original = previous?.toString('utf8') ?? ''
      const published = mergeQqBotPatch(original, Boolean(enabled))
      if (published === original) return undefined
      const publishedBytes = Buffer.from(published)
      await writeFileAtomic(patchPath, publishedBytes, { mode: 0o600 })
      rollback = () => runOrderedFileTransaction(target, async lockedPath => {
        const current = await readFileIfPresent(lockedPath)
        if (current === undefined ? previous === undefined : previous?.equals(current)) return
        if (current?.equals(publishedBytes)) {
          if (previous === undefined) await rm(lockedPath)
          else await writeFileAtomic(lockedPath, previous, { mode: 0o600 })
          return
        }
        const text = current?.toString('utf8')
        if (text === undefined || !current.equals(Buffer.from(text)) || previous && !previous.equals(Buffer.from(original))) {
          throw new RestoreProfileConflict('QQ Bot profile patch changed after activation')
        }
        const restored = restoreQqBotSection(original, published, text)
        await writeFileAtomic(lockedPath, restored, { mode: 0o600 })
      })
      return rollback
    })
  } catch (error) {
    // The SDK can report a lock-cleanup error after the patch was published.
    if (!rollback) throw error
    return rollback
  }
}

export async function setQqBotProfileEnabled(options) {
  return Boolean(await applyQqBotProfileEnabled(options))
}
