import { FEATURE_EVENT_POLICY } from './feature-telemetry.mjs'

export const PRODUCT_BATCH_MAX_BYTES = 16_384
export const PRODUCT_BATCH_MAX_EVENTS = 20

export const PRODUCT_EVENT_POLICY = Object.freeze({
  ...FEATURE_EVENT_POLICY,
  app_launch: Object.freeze({
    outcomes: new Set(['started']),
    details: new Set(['normal', 'updated', 'deep-link', 'unknown']),
    buckets: new Set(['none']),
  }),
  runtime_start_result: Object.freeze({
    outcomes: new Set(['ready', 'failed']),
    details: new Set([
      'none',
      'http',
      'pipe',
      'runtime-missing',
      'port-conflict',
      'integrity-failed',
      'repeated-crash',
      'startup-failed',
      'unknown',
    ]),
    buckets: new Set(['under-2s', '2-5s', '5-15s', '15-60s', 'over-60s', 'unknown']),
  }),
  direct_start_ready: Object.freeze({
    outcomes: new Set(['ready']),
    details: new Set(['fresh-home', 'existing-home', 'repaired', 'unknown']),
    buckets: new Set(['under-2s', '2-5s', '5-15s', '15-60s', 'over-60s', 'unknown']),
  }),
  full_start_failed: Object.freeze({
    outcomes: new Set(['failed']),
    details: new Set([
      'plugin-startup',
      'profile-invalid',
      'runtime-missing',
      'port-conflict',
      'integrity-failed',
      'repeated-crash',
      'startup-failed',
      'unknown',
    ]),
    buckets: new Set(['under-2s', '2-5s', '5-15s', '15-60s', 'over-60s', 'unknown']),
  }),
  repair_agent_started: Object.freeze({
    outcomes: new Set(['started']),
    details: new Set(['default-model', 'fallback-model']),
    buckets: new Set(['none']),
  }),
  repair_agent_succeeded: Object.freeze({
    outcomes: new Set(['succeeded']),
    details: new Set(['default-model', 'fallback-model']),
    buckets: new Set(['under-2s', '2-5s', '5-15s', '15-60s', 'over-60s', 'unknown']),
  }),
  repair_agent_failed: Object.freeze({
    outcomes: new Set(['failed']),
    details: new Set([
      'model-unavailable',
      'model-error',
      'timeout',
      'invalid-result',
      'verification-failed',
      'restart-failed',
      'rollback-failed',
      'budget-exhausted',
      'unknown',
    ]),
    buckets: new Set(['under-2s', '2-5s', '5-15s', '15-60s', 'over-60s', 'unknown']),
  }),
  builtins_fallback_ready: Object.freeze({
    outcomes: new Set(['ready']),
    details: new Set(['no-model', 'repair-failed', 'budget-exhausted', 'full-retry-failed', 'settings-recovery-required', 'unknown']),
    buckets: new Set(['under-2s', '2-5s', '5-15s', '15-60s', 'over-60s', 'unknown']),
  }),
  installation_repair_required: Object.freeze({
    outcomes: new Set(['blocked']),
    details: new Set(['runtime-missing', 'integrity-failed', 'unsupported', 'unknown']),
    buckets: new Set(['none']),
  }),
  runtime_recovery_action: Object.freeze({
    outcomes: new Set(['requested']),
    details: new Set(['retry', 'repair', 'safe-mode', 'disable-plugin']),
    buckets: new Set(['none']),
  }),
  surface_opened: Object.freeze({
    outcomes: new Set(['opened']),
    details: new Set(['settings', 'extensions', 'community', 'updates', 'help', 'conversation-import']),
    buckets: new Set(['none']),
  }),
  update_result: Object.freeze({
    outcomes: new Set(['current', 'available', 'downloaded', 'install-requested', 'error']),
    details: new Set(['automatic', 'manual', 'none']),
    buckets: new Set(['none']),
  }),
  update_available: Object.freeze({
    outcomes: new Set(['available']),
    details: new Set(['automatic', 'manual', 'none']),
    buckets: new Set(['none']),
  }),
  update_downloaded: Object.freeze({
    outcomes: new Set(['downloaded']),
    details: new Set(['automatic', 'manual', 'none']),
    buckets: new Set(['none']),
  }),
  update_install_requested: Object.freeze({
    outcomes: new Set(['requested']),
    details: new Set(['automatic', 'manual', 'none']),
    buckets: new Set(['none']),
  }),
  update_completed: Object.freeze({
    outcomes: new Set(['completed']),
    details: new Set(['receipt']),
    buckets: new Set(['none']),
  }),
  update_error: Object.freeze({
    outcomes: new Set(['error']),
    details: new Set(['automatic', 'manual', 'none']),
    buckets: new Set(['none']),
  }),
  dock_entry_impression: Object.freeze({
    outcomes: new Set(['shown']),
    details: new Set(['settings-adjacent']),
    buckets: new Set(['none']),
  }),
  dock_nudge_shown: Object.freeze({
    outcomes: new Set(['shown']),
    details: new Set(['first-three-launches']),
    buckets: new Set(['none']),
  }),
  dock_nudge_dismissed: Object.freeze({
    outcomes: new Set(['dismissed']),
    details: new Set(['close', 'escape', 'clicked', 'limit']),
    buckets: new Set(['none']),
  }),
  dock_entry_click: Object.freeze({
    outcomes: new Set(['clicked']),
    details: new Set(['settings-adjacent']),
    buckets: new Set(['none']),
  }),
  dock_opened: Object.freeze({
    outcomes: new Set(['opened', 'failed']),
    details: new Set(['settings-adjacent']),
    buckets: new Set(['none']),
  }),
  extension_operation: Object.freeze({
    outcomes: new Set(['success', 'failure']),
    details: new Set(['install', 'update', 'remove', 'enable', 'disable']),
    buckets: new Set(['none']),
  }),
  value_mode_entry: Object.freeze({
    outcomes: new Set(['selected']),
    details: new Set(['configured', 'unconfigured']),
    buckets: new Set(['none']),
  }),
  value_mode_onboarding: Object.freeze({
    outcomes: new Set(['shown', 'completed', 'dismissed', 'failed']),
    details: new Set(['hero', 'header', 'settings']),
    buckets: new Set(['none']),
  }),
  value_mode_state: Object.freeze({
    outcomes: new Set(['enabled', 'disabled', 'failed']),
    details: new Set(['onboarding', 'manual', 'auto', 'settings']),
    buckets: new Set(['none']),
  }),
  value_mode_strategy: Object.freeze({
    outcomes: new Set(['selected']),
    details: new Set(['saver', 'balanced', 'powerful']),
    buckets: new Set(['none']),
  }),
  value_mode_call: Object.freeze({
    outcomes: new Set(['started', 'failed']),
    details: new Set(['controller', 'subagent']),
    buckets: new Set(['none']),
  }),
  app_session_end: Object.freeze({
    outcomes: new Set(['closed']),
    details: new Set(['normal']),
    buckets: new Set(['under-5m', '5-30m', '30-120m', 'over-120m']),
  }),
})

// Schemas 2 and 3 keep the product dimensions that their original receiver accepted.
const legacyFeatures = new Set([
  'feature_project', 'feature_attachment', 'feature_skill',
  'feature_dock_setting', 'feature_agent_team', 'feature_local_lan',
])

function omitDetail(policy, detail) {
  return Object.freeze({ ...policy, details: new Set([...policy.details].filter(value => value !== detail)) })
}

const legacyOverrides = Object.freeze({
  feature_dock_setting: omitDetail(PRODUCT_EVENT_POLICY.feature_dock_setting, 'control-center'),
  builtins_fallback_ready: omitDetail(PRODUCT_EVENT_POLICY.builtins_fallback_ready, 'settings-recovery-required'),
})

export function productEventPolicy(name, schema) {
  if (typeof name !== 'string' || !Object.hasOwn(PRODUCT_EVENT_POLICY, name)) return undefined
  const policy = PRODUCT_EVENT_POLICY[name]
  if (schema !== 2 && schema !== 3) return policy
  if (name.startsWith('feature_') && !legacyFeatures.has(name)) return undefined
  return Object.hasOwn(legacyOverrides, name) ? legacyOverrides[name] : policy
}
