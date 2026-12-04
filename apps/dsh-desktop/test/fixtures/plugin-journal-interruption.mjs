import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'

import { PluginStagingManager } from '../../src/extensions/plugin-staging.mjs'
import { UserPluginArchive } from '../../src/user-plugin-archive.mjs'

const [kind, profileDir, transactionRoot, transactionId, point] = process.argv.slice(2)
const nodeModules = join(profileDir, 'node_modules')
const interruptsSwap = kind === 'nodes' || kind === 'snapshot-restore'
const manager = new PluginStagingManager({ profileDir, transactionRoot })
const journal = kind === 'upgrade' ? manager.journalPath(transactionId) : join(transactionRoot, 'journal', transactionId + '.json')
const rename = fs.rename
fs.rename = async (from, to) => {
  await rename(from, to)
  if (interruptsSwap) {
    if ((point === 'displaced' && from === nodeModules) || (point === 'published' && to === nodeModules)) process.exit(73)
  } else if (from === journal || to === journal) process.exit(73)
}
const remove = fs.rm
fs.rm = async (path, options) => {
  if (interruptsSwap && point === 'cleanup' && options?.recursive && path.includes('.dsh-desktop-user-plugin-swap-')) {
    await remove(join(path, 'incoming'), { recursive: true, force: true })
    process.exit(73)
  }
  return remove(path, options)
}
syncBuiltinESMExports()
if (kind === 'upgrade') await manager.advance(transactionId, 'MANAGED_LINKS_REPAIRED')
else {
  const archive = new UserPluginArchive({ profileDir, archiveDir: transactionRoot })
  if (kind === 'nodes') await archive._rollback(transactionId)
  else if (kind === 'snapshot-restore') await archive.restore(transactionId)
  else await archive._markApplied(transactionId)
}
throw new Error('interruption point was not reached')
