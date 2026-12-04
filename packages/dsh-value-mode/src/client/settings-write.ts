import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ModelRouteSelection, ValueModeConfig, ValueModeSettingsScope, ValueModeStrategy } from '../core/config.ts'
import type { ValueModeLocaleKey } from './locales.ts'

export interface ValueModeWritableSettingsScope extends ValueModeSettingsScope<ValueModeConfig> {
  set(field: string, value: unknown): Promise<boolean | void>
  mutate?: ConfigForm<ValueModeConfig>['mutate']
}

export interface ValueModeSetupDraft {
  expert: ModelRouteSelection
  executor: ModelRouteSelection
  strategy: ValueModeStrategy
}

/** Both setup guides submit the same configuration, with activation last for set-only forms. */
export function valueModeSetupPatch({ expert, executor, strategy }: ValueModeSetupDraft): ValueModeConfig {
  return { expert, executor, strategy, enabled: true }
}

/** Compare settings values after JSON transport omits optional undefined keys. */
function sameSetting(actual: unknown, expected: unknown): boolean {
  if (Object.is(actual, expected)) return true
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length
      && expected.every((value, index) => sameSetting(actual[index], value))
  }
  if (typeof actual !== 'object' || actual === null || Array.isArray(actual)
    || typeof expected !== 'object' || expected === null) return false
  const actualRecord = actual as Record<string, unknown>
  const entries = Object.entries(expected).filter(([, value]) => value !== undefined)
  return Object.values(actualRecord).filter(value => value !== undefined).length === entries.length
    && entries.every(([key, value]) => sameSetting(actualRecord[key], value))
}

/**
 * Current forms confirm the whole patch through one Host mutation. Older
 * set-only forms may resolve after a refusal, so serialize and verify their
 * explicit user overrides before reporting success.
 */
export function createValueModeSettingsWriter(
  scope: ValueModeWritableSettingsScope,
  t: (key: ValueModeLocaleKey) => string,
): (patch: Partial<ValueModeConfig>) => Promise<void> {
  let tail: Promise<void> = Promise.resolve()
  return (patch) => {
    const entries = Object.entries(structuredClone(patch))
    const task = tail.then(async () => {
      if (!entries.length) return
      if (typeof scope.mutate === 'function') {
        const before = scope.getSnapshot()
        if (before.status !== 'ready' || !before.writable) throw new Error(t('settingsNotWritable'))
        const operations = entries.map(([field, value]) => value === undefined
          ? { op: 'unset' as const, path: [field] }
          : { op: 'set' as const, path: [field], value: JSON.parse(JSON.stringify(value)) })
        if (!await scope.mutate(operations)) throw new Error(t('settingsSaveFailed'))
        return
      }
      for (const [key, value] of entries) {
        const before = scope.getSnapshot()
        if (before.status !== 'ready' || !before.writable) throw new Error(t('settingsNotWritable'))
        if (await scope.set(key, value) === false) throw new Error(t('settingsSaveFailed'))
        const accepted = scope.getSnapshot()
        const user = accepted.user
        // An equal inherited value does not prove that this explicit override
        // was saved. The raw user layer must acknowledge the requested field.
        if (accepted.status !== 'ready' || typeof user !== 'object' || user === null
          || !Object.hasOwn(user, key) || !sameSetting((user as Record<string, unknown>)[key], value)) {
          throw new Error(t('settingsSaveFailed'))
        }
      }
    })
    tail = task.catch(() => {})
    return task
  }
}
