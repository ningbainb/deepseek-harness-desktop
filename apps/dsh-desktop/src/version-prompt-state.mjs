import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { runOrderedFileOperation, withFileLock, writeJsonAtomic } from './atomic-write-adapter.mjs'

export const STAR_PROMPT_SUCCESSFUL_TURNS_REQUIRED = 3

function normalizeShownVersions(value) {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((version) => typeof version === 'string').slice(-32))]
}

async function readState(path) {
  let state
  try {
    state = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error?.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
  }
  const hasProgress = typeof state?.progressVersion === 'string' && Array.isArray(state.completedTurns)
  return {
    shownVersions: normalizeShownVersions(state?.shownVersions),
    pendingVersion: typeof state?.pendingVersion === 'string' ? state.pendingVersion : undefined,
    progressVersion: hasProgress ? state.progressVersion : undefined,
    completedTurns: hasProgress
      ? [...new Set(state.completedTurns.filter(turn => typeof turn === 'string' && /^[a-f0-9]{64}$/u.test(turn)))].slice(0, STAR_PROMPT_SUCCESSFUL_TURNS_REQUIRED)
      : undefined,
  }
}

export function readVersionPromptState(path) {
  return runOrderedFileOperation(path, readState)
}

/** Read and publish one synchronous state transition under the file's writer lock. */
export function updateVersionPromptState(path, decide) {
  return runOrderedFileOperation(path, async absolute => {
    await mkdir(dirname(absolute), { recursive: true })
    return withFileLock(absolute, async () => {
      const { next, result } = decide(await readState(absolute))
      if (next !== undefined) await writeJsonAtomic(absolute, { schemaVersion: 1, ...next })
      return result
    })
  })
}

export function withVersionPromptShown(state, version) {
  const clearsProgress = state.progressVersion === version
  return {
    ...state,
    shownVersions: normalizeShownVersions([...state.shownVersions, version]),
    pendingVersion: state.pendingVersion === version ? undefined : state.pendingVersion,
    progressVersion: clearsProgress ? undefined : state.progressVersion,
    completedTurns: clearsProgress ? undefined : state.completedTurns,
  }
}

export function claimVersionPrompt(path, version, { suppressIfUnmarked = false } = {}) {
  return updateVersionPromptState(path, state => {
    if (state.shownVersions.includes(version) || (suppressIfUnmarked && state.pendingVersion !== version)) {
      return { result: false }
    }
    return { result: true, next: withVersionPromptShown(state, version) }
  })
}

export function markVersionPromptPending(path, version) {
  return updateVersionPromptState(path, state => state.shownVersions.includes(version)
    ? { result: false }
    : { result: true, next: { ...state, pendingVersion: version } })
}

export async function isVersionPromptShown(path, version) {
  const { shownVersions } = await readVersionPromptState(path)
  return shownVersions.includes(version)
}

export function markVersionPromptShown(path, version) {
  return claimVersionPrompt(path, version)
}
