import { existsSync } from 'node:fs'
import { extname } from 'node:path'

export function resolveSourceElectronPath(path) {
  if (process.platform !== 'win32' || extname(path) || existsSync(path)) return path

  // Electron returns the bare name for an override distribution without path.txt.
  const windowsExecutable = `${path}.exe`
  return existsSync(windowsExecutable) ? windowsExecutable : path
}
