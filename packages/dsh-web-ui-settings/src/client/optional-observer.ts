function warnObserverFailure(): void {
  // The thrown value can contain network payloads, credentials or user text.
  console.warn('[web-ui-settings] Optional observer failed')
}

/** Only for notifications and teardown. A failed permission check or a
 * failed operation must still propagate to its caller. */
export function notifyObserver(run: () => unknown): void {
  try {
    const result = run()
    if (result != null) void Promise.resolve(result).catch(warnObserverFailure)
  } catch { warnObserverFailure() }
}
