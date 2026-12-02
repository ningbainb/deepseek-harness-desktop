import { lstatSync, watch, type FSWatcher } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'

type Change = (event: string, filename: string | null) => void
type Spawn = (path: string, options: { recursive: true; persistent: false },
  listener: (event: string, filename: string | Buffer | null) => void) => FSWatcher

interface Subscriber {
  change: Change
  fault: () => void
}

interface Observation {
  identity: string
  watcher: FSWatcher
  subscribers: Set<Subscriber>
}

/** One non-persistent native handle per canonical workspace in this host. */
export class WorkspaceWatchRegistry {
  readonly #roots = new Map<string, Observation>()

  // Node's Linux recursive watcher can throw outside its error event when a
  // watched directory is replaced by a file. Consumers have a scan fallback.
  constructor(private readonly spawn: Spawn | undefined = process.platform === 'linux' ? undefined : watch) {}

  #lost(key: string, observation: Observation): void {
    if (this.#roots.get(key) !== observation) return
    this.#roots.delete(key)
    observation.watcher.close()
    for (const item of [...observation.subscribers]) {
      try { item.fault() } catch { /* Consumers handle their own fallback. */ }
    }
    observation.subscribers.clear()
  }

  subscribe(root: string, change: Change, fault: () => void): (() => void) | undefined {
    if (!this.spawn || !isAbsolute(root)) return
    const path = resolve(root)
    const key = process.platform === 'win32' ? path.toLowerCase() : path
    let identity
    try {
      const info = lstatSync(path, { bigint: true })
      if (!info.isDirectory()) return
      identity = `${info.dev}:${info.ino}`
    } catch { return }
    let observation = this.#roots.get(key)
    if (observation && observation.identity !== identity) {
      this.#lost(key, observation)
      observation = undefined
    }
    if (!observation) {
      const subscribers = new Set<Subscriber>()
      let watcher
      try {
        watcher = this.spawn(path, { recursive: true, persistent: false }, (event, filename) => {
          const name = Buffer.isBuffer(filename) ? filename.toString('utf8') : filename
          for (const item of [...subscribers]) {
            try { item.change(event, name) } catch { /* Keep other consumers active. */ }
          }
        })
      } catch { return undefined }
      const created = { identity, watcher, subscribers }
      observation = created
      this.#roots.set(key, created)
      const lost = () => this.#lost(key, created)
      watcher.on('error', lost)
      watcher.once('close', lost)
    }
    const subscribed = observation
    const item = { change, fault }
    subscribed.subscribers.add(item)
    return () => {
      subscribed.subscribers.delete(item)
      if (!subscribed.subscribers.size && this.#roots.get(key) === subscribed) {
        this.#roots.delete(key)
        subscribed.watcher.close()
      }
    }
  }
}

const key = Symbol.for('dsh-workspace-native-watch-v1')
const host = globalThis as typeof globalThis & { [key]?: WorkspaceWatchRegistry }
export const nativeWorkspaceWatch = host[key] ??= new WorkspaceWatchRegistry()
