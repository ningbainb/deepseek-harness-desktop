import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'

import { PluginStagingManager } from '../../src/extensions/plugin-staging.mjs'
import { UserPluginArchive } from '../../src/user-plugin-archive.mjs'

const [kind, profileDir, transactionRoot, transactionId] = process.argv.slice(2)
const manager = new PluginStagingManager({ profileDir, transactionRoot })
const journal = kind === 'upgrade' ? manager.journalPath(transactionId) : join(transactionRoot, 'journal', transactionId + '.json')
const rename = fs.rename
fs.rename = async (from, to) => {
  await rename(from, to)
  // Simulate abrupt exit immediately after the first rename touching the live journal.
  if (from === journal || to === journal) process.exit(73)
}
syncBuiltinESMExports()
if (kind === 'upgrade') await manager.advance(transactionId, 'MANAGED_LINKS_REPAIRED')
else await new UserPluginArchive({ profileDir, archiveDir: transactionRoot })._markApplied(transactionId)
throw new Error('journal interruption point was not reached')
