import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { posix } from 'node:path'

// Use the same ASAR implementation as the installed desktop packager.
const require = createRequire(import.meta.url)
const builderRequire = createRequire(require.resolve('electron-builder/package.json'))
const asar = builderRequire('@electron/asar')

export function verifyAsarIntegrity(archivePath, { requiredFiles = [], applicationFiles } = {}) {
  const includes = applicationFiles?.filter(pattern => !pattern.startsWith('!'))
  const excludes = applicationFiles?.filter(pattern => pattern.startsWith('!')).map(pattern => pattern.slice(1))
  asar.uncache(archivePath)
  for (const name of requiredFiles) {
    let entry
    try { entry = asar.statFile(archivePath, name) } catch { /* Report a stable package boundary error below. */ }
    if (!entry || entry.files || entry.link || entry.unpacked) {
      throw new Error(`ASAR required packed file missing: ${name}`)
    }
  }
  let verified = 0
  for (const archiveEntry of asar.listPackage(archivePath)) {
    const name = archiveEntry.replace(/^[/\\]/u, '')
    const entry = asar.statFile(archivePath, name)
    if (entry.files) continue
    const relativePath = name.replaceAll('\\', '/')
    // The dependency collector owns node_modules. All other files, including
    // unpacked application code, must be selected by the product's own config.
    if (includes && !relativePath.startsWith('node_modules/')
      && (!includes.some(pattern => posix.matchesGlob(relativePath, pattern))
        || excludes.some(pattern => posix.matchesGlob(relativePath, pattern)))) {
      throw new Error(`Undeclared ASAR application file: ${relativePath}`)
    }
    if (entry.link || entry.unpacked) continue
    if (entry.integrity?.algorithm !== 'SHA256') {
      throw new Error(`ASAR entry lacks SHA256 integrity: ${name}`)
    }
    const contents = asar.extractFile(archivePath, name)
    const hash = createHash('sha256').update(contents).digest('hex')
    if (contents.length !== entry.size || hash !== entry.integrity.hash) {
      throw new Error(`ASAR entry integrity mismatch: ${name}`)
    }
    verified += 1
  }
  if (verified === 0) throw new Error('ASAR contains no packed files to verify')
  return verified
}
