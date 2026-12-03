import { runOrderedFileTransaction, writePrivateJson } from './atomic-write-adapter.mjs'
import { readFileIfPresent } from './read-file-if-present.mjs'

export const DOCK_NUDGE_LAUNCH_LIMIT = 3

function shownLaunchesOf(value) {
  if (
    value === null
    || typeof value !== 'object'
    || Array.isArray(value)
    || Object.keys(value).length !== 2
    || value.schemaVersion !== 1
    || !Number.isInteger(value.shownLaunches)
    || value.shownLaunches < 0
    || value.shownLaunches > DOCK_NUDGE_LAUNCH_LIMIT
  ) return undefined
  return value.shownLaunches
}

async function readAvailableLaunchCount(path) {
  const text = await readFileIfPresent(path, 'utf8')
  if (text === undefined) return 0
  try {
    const count = shownLaunchesOf(JSON.parse(text))
    return count === DOCK_NUDGE_LAUNCH_LIMIT ? undefined : count
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return undefined
  }
}

/** Persists only how many app launches actually displayed the Dock nudge. */
export class DockNudgeStore {
  #claim
  #dismissed = false

  constructor({ path } = {}) {
    if (typeof path !== 'string' || path.length === 0) {
      throw new TypeError('Dock nudge state path is required')
    }
    this.path = path
  }

  async claimLaunch() {
    this.#claim ??= this.#claimLaunch().catch(error => {
      this.#claim = undefined
      throw error
    })
    const eligible = await this.#claim
    return eligible && !this.#dismissed
  }

  async dismiss() {
    if (this.#claim === undefined || this.#dismissed) return false
    const eligible = await this.#claim
    if (!eligible || this.#dismissed) return false
    this.#dismissed = true
    return true
  }

  async #claimLaunch() {
    if (await readAvailableLaunchCount(this.path) === undefined) return false
    return runOrderedFileTransaction(this.path, async path => {
      const shownLaunches = await readAvailableLaunchCount(path)
      if (shownLaunches === undefined) return false
      await writePrivateJson(path, { schemaVersion: 1, shownLaunches: shownLaunches + 1 })
      return true
    }, { dirMode: 0o700 })
  }
}
