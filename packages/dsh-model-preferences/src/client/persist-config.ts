import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ModelPreferencesConfig } from '../core/config.ts'

const EDITABLE_FIELDS = ['pinnedModels', 'providerOrder', 'disabledProviders'] as const
const PERSISTED_FIELDS = [...EDITABLE_FIELDS, 'recentModels'] as const

type PreferenceField = typeof PERSISTED_FIELDS[number]
type ModelPreferenceForm = Pick<ConfigForm<ModelPreferencesConfig>, 'mutate'>

export interface ModelPreferenceDraft {
  baseline: ModelPreferencesConfig
  value: ModelPreferencesConfig
  reset?: true
}

function differs(field: PreferenceField, left: ModelPreferencesConfig, right: ModelPreferencesConfig): boolean {
  return JSON.stringify(left[field]) !== JSON.stringify(right[field])
}

function editedFields(draft: ModelPreferenceDraft): readonly PreferenceField[] {
  return draft.reset ? PERSISTED_FIELDS : EDITABLE_FIELDS.filter(field => differs(field, draft.value, draft.baseline))
}

function copyFields(destination: ModelPreferencesConfig, source: ModelPreferencesConfig, fields: readonly PreferenceField[]): ModelPreferencesConfig {
  return { ...destination, ...Object.fromEntries(fields.map(field => [field, source[field]])) }
}

function preferenceMutations(config: ModelPreferencesConfig, fields: readonly PreferenceField[]) {
  return fields.map(field => ({
    op: 'set' as const,
    path: [field],
    value: config[field].map(entry => typeof entry === 'string' ? entry : { ...entry }),
  }))
}

/** Capture current values for new edits and retain the baseline for pending ones. */
export function editModelPreferences(live: ModelPreferencesConfig, value: ModelPreferencesConfig, previous: ModelPreferenceDraft | null): ModelPreferenceDraft {
  if (previous?.reset) return { ...previous, value }
  return { baseline: previous ? copyFields(live, previous.baseline, editedFields(previous)) : live, value }
}

/** Return both drafts to the editor after a refused commit, keeping the earliest baseline per field. */
export function mergeRefusedModelPreferences(live: ModelPreferencesConfig, submitted: ModelPreferenceDraft, later: ModelPreferenceDraft | null): ModelPreferenceDraft {
  if (!later) return submitted
  const submittedFields = editedFields(submitted)
  const laterFields = editedFields(later)
  return {
    ...submitted,
    baseline: copyFields(copyFields(live, later.baseline, laterFields), submitted.baseline, submittedFields),
    value: copyFields(copyFields(live, submitted.value, submittedFields), later.value, laterFields),
  }
}

/** Overlay pending edits on the latest preferences and flag overlapping writes. */
export function planModelPreferencesSave(live: ModelPreferencesConfig, draft: ModelPreferenceDraft) {
  const fields = editedFields(draft)
  const changed = fields.filter(field => differs(field, draft.value, live))
  return {
    value: copyFields(live, draft.value, fields),
    conflict: changed.some(field => differs(field, draft.baseline, live)),
    operations: preferenceMutations(draft.value, draft.reset ? fields : changed),
  }
}

export function persistModelPreferencesConfig(
  form: ModelPreferenceForm,
  config: ModelPreferencesConfig,
  revision?: number,
): Promise<boolean> {
  return form.mutate(preferenceMutations(config, PERSISTED_FIELDS), revision)
}
