import { posix, win32 } from 'node:path'

export interface PathContext { home: string; dshHome: string; cwd: string; windows?: boolean }

export function absoluteInput(path: string, scope: PathContext): string {
  const paths = scope.windows ? win32 : posix
  const expanded = /^~(?:[/\\]|$)/.test(path) ? paths.join(scope.home, path.slice(1)) : path
  return paths.resolve(scope.cwd, expanded)
}

/** Return only a rule identifier, suitable for the audit ring. */
export function sensitivePath(path: string, scope: PathContext): string | undefined {
  const normalize = (p: string) => {
    const abs = absoluteInput(p, scope)
    if (!scope.windows) return abs
    return abs.replace(/^\\\\\?\\/, '').replaceAll('\\', '/').toLowerCase()
      .split('/').map(part => part.replace(/[ .]+$/, '')).join('/')
  }
  const full = normalize(path)
  const home = normalize(scope.home)
  const name = full.slice(full.lastIndexOf('/') + 1).split(':')[0]!
  for (const directory of ['.ssh', '.aws', '.gnupg', '.kube']) {
    if (full === home + '/' + directory || full.startsWith(home + '/' + directory + '/')) return directory.slice(1)
  }
  if (full.startsWith(home + '/') && ['.npmrc', '.pypirc', '.git-credentials'].includes(name)
      && full.slice(home.length + 1).split(':')[0] === name) return 'home-credentials'
  if (full === home + '/.docker/config.json' || full.startsWith(home + '/.docker/config.json:')) return 'docker-credentials'
  if (full.split('/').includes('test-data')) return 'test-data'
  if (full === normalize(scope.dshHome) + '/.credentials.yaml' || full.startsWith(normalize(scope.dshHome) + '/.credentials.yaml:')) return 'dsh-credentials'
  if (/^\.env(?:\.|$)/.test(name) && !['.env.example', '.env.template'].includes(name)) return 'dotenv'
  if (/\.(?:pem|key)$/i.test(name) || name === 'id_rsa' || name === 'id_ed25519') return 'private-key'
  if (/(?:^|\/)(?:default|profile \d+)\/(?:network\/)?(?:cookies|login data)(?::|$)/i.test(full)) return 'browser-credentials'
  return undefined
}
