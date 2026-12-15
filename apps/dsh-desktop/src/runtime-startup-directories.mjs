import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join, sep } from 'node:path'

// The SDK resolves the same installation directories in its router and HMR
// snapshots. Avoid walking every ancestor in JS on Windows. Never remember
// a resolution across calls, since the profile can be relinked during boot.
export function startupDirectoryResolver(original, readLink, appRoot, profileDir) {
  const installation = join(appRoot, 'node_modules') + sep
  const profile = join(profileDir, 'node_modules') + sep
  const directPackage = /^(?:@[a-z0-9_.-]+[\\/])?[a-z0-9][a-z0-9_.-]*$/iu
  return new Proxy(original, {
    apply(target, receiver, args) {
      const [path] = args
      if (args.length === 1 && typeof path === 'string') {
        const linked = path.startsWith(profile)
        const root = linked ? profile : installation
        if (linked || path.startsWith(root)) {
          const name = path.slice(root.length)
          if (directPackage.test(name)) {
            const expected = installation + name
            try {
              // Require exact spelling, including case. Native paths alone can
              // expand short names or follow an intermediate override.
              if ((!linked || readLink(path) === expected) && original.native(path) === expected) return expected
            } catch { /* Preserve the original error or fallback spelling. */ }
          }
        }
      }
      return Reflect.apply(target, receiver, args)
    },
  })
}

export function installStartupDirectoryResolver(appRoot, profileDir) {
  const original = fs.realpathSync
  if (typeof original.native !== 'function') return
  const resolver = startupDirectoryResolver(original, fs.readlinkSync, appRoot, profileDir)
  fs.realpathSync = resolver
  syncBuiltinESMExports()
  return () => {
    if (fs.realpathSync !== resolver) return
    fs.realpathSync = original
    syncBuiltinESMExports()
  }
}
