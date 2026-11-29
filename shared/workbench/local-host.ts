import { createHash } from 'node:crypto'
import { homedir, hostname } from 'node:os'
import { resolve } from 'node:path'

/** Process-local namespace shared by the host catalog and task projections. */
export function localWorkbenchHostId(): string {
  const identity = [hostname(), resolve(process.env.DSH_HOME ?? homedir()), process.env.DSH_PROFILE ?? 'web']
  return 'local-' + createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 24)
}
