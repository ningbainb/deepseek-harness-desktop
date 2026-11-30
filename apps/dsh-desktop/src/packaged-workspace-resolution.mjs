import { registerHooks } from 'node:module'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Preserve the normal Node lookup and exports rules, then unify only shipped alias files. */
export function installPackagedWorkspaceResolution(modulesRoot, aliases) {
  const paths = Object.entries(aliases).map(([legacy, canonical]) => [
    pathToFileURL(join(modulesRoot, legacy) + sep).href,
    pathToFileURL(join(modulesRoot, canonical) + sep).href,
  ])
  return registerHooks({ resolve(specifier, context, nextResolve) {
    const result = nextResolve(specifier, context)
    if (!result.url?.includes('/@linxin666/')) return result
    for (const [legacy, canonical] of paths) {
      if (result.url.startsWith(legacy)) return { ...result, url: canonical + result.url.slice(legacy.length) }
    }
    return result
  } })
}
