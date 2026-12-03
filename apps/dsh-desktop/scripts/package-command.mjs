import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import workspaceManifest from '../../../package.json' with { type: 'json' }

export const APP_DIRECTORY = resolve(import.meta.dirname, '..')

export function electronBuilderEnvironment(platform, arch, env = process.env) {
  const builderEnv = { ...env }
  if (platform === 'win32' || platform === 'darwin') builderEnv.CSC_IDENTITY_AUTO_DISCOVERY = 'false'
  // Direct Node invocations need a pnpm user agent so the builder collects optional native modules.
  if (typeof builderEnv.npm_config_user_agent !== 'string' || !builderEnv.npm_config_user_agent.includes('pnpm')) {
    const version = /^pnpm@([^+]+)/u.exec(workspaceManifest.packageManager)?.[1]
    if (!version) throw new Error('The workspace packageManager must specify a pnpm version')
    builderEnv.npm_config_user_agent = 'pnpm/' + version + ' npm/? node/? ' + platform + ' ' + arch
  }
  return builderEnv
}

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
