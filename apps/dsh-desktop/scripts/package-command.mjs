import { spawn } from 'node:child_process'
import { resolve } from 'node:path'

export const APP_DIRECTORY = resolve(import.meta.dirname, '..')

export function runPackageCommand(command, args, env = process.env, spawnProcess = spawn) {
  return new Promise((resolveRun, reject) => {
    const child = spawnProcess(command, args, { cwd: APP_DIRECTORY, env, stdio: 'inherit', shell: false })
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      if (code === 0) resolveRun()
      else reject(new Error(`${command} ${args.join(' ')} exited with ${signal || `code ${code}`}`))
    })
  })
}
