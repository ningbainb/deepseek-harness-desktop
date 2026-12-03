import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { runOrderedFileOperation, writeFileAtomic } from './atomic-write-adapter.mjs'

export const PRIMARY_FULL_USER_OVERLAY_FILENAME = 'primary-full-user.yml'
export const FULL_USER_RUNTIME_OVERLAY = `- id: sandbox-policy
  name: '@deepseek-ai/dsh-sandbox-policy'
  disabled: false
  config:
    mode: danger-full-access
- id: approval
  name: '@deepseek-ai/dsh-user-approval'
  disabled: false
  config:
    policy: ask
`

function assertDesktopStateDirectory(value) {
  if (typeof value !== 'string' || !isAbsolute(value)) {
    throw new TypeError('full-user overlay Desktop state directory must be an absolute path')
  }
  return value
}

export function primaryFullUserOverlayPath({ userData } = {}) {
  return join(assertDesktopStateDirectory(userData), 'runtime-overlays', PRIMARY_FULL_USER_OVERLAY_FILENAME)
}

export async function writePrimaryFullUserOverlay({ userData } = {}) {
  const path = primaryFullUserOverlayPath({ userData })
  return runOrderedFileOperation(path, async target => {
    await writeFileAtomic(target, FULL_USER_RUNTIME_OVERLAY, { mode: 0o600, dirMode: 0o700 })
    if (await readFile(target, 'utf8') !== FULL_USER_RUNTIME_OVERLAY) {
      throw new Error('primary Runtime full-user overlay did not verify after atomic write')
    }
    return target
  })
}

