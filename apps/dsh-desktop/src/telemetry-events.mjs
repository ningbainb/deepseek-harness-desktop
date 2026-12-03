import { exactFields } from './cost-mode-events.mjs'
import { PRODUCT_EVENT_POLICY, productEventPolicy } from './product-telemetry-policy.mjs'
import { UPDATE_DIAGNOSTIC_EVENTS, validUpdateEventDiagnostic } from './update-diagnostics.mjs'

const APP_VERSION_PATTERN = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,20})?$/u
const DIMENSION_FIELDS = Object.freeze(['outcome', 'detail', 'bucket'])
const ACTOR_FIELDS = Object.freeze(['installationActor', 'dailyActor', 'monthlyActor'])
const ACTOR_PATTERN = /^[a-f0-9]{64}$/u

function operatingSystemFamily(platform, release) {
  if (platform === 'darwin') return 'macos'
  if (platform === 'linux') return 'linux'
  if (platform !== 'win32' || typeof release !== 'string') return 'windows-other'
  const [major, minor, buildText] = release.split('.')
  const build = Number.parseInt(buildText ?? '', 10)
  if (major === '10' && minor === '0' && Number.isInteger(build)) {
    return build >= 22_000 ? 'windows-11' : 'windows-10'
  }
  return 'windows-other'
}

function languageFamily(locale) {
  const normalized = typeof locale === 'string' ? locale.trim().toLowerCase() : ''
  if (normalized === 'zh' || normalized.startsWith('zh-') || normalized.startsWith('zh_')) return 'zh'
  if (normalized === 'en' || normalized.startsWith('en-') || normalized.startsWith('en_')) return 'en'
  return 'other'
}

export function normalizeProductContext({ version, platform, osRelease, locale }) {
  if (typeof version !== 'string' || !APP_VERSION_PATTERN.test(version)) {
    throw new TypeError('invalid product telemetry version')
  }
  return Object.freeze({
    appVersion: version,
    channel: version.includes('-') ? 'prerelease' : 'stable',
    os: operatingSystemFamily(platform, osRelease),
    language: languageFamily(locale),
  })
}

export function createProductEvent(context, actors, name, dimensions) {
  if (!exactFields(context, ['appVersion', 'channel', 'os', 'language'])) {
    throw new TypeError('invalid product telemetry context')
  }
  const hasUpdate = UPDATE_DIAGNOSTIC_EVENTS.includes(name) && dimensions?.update !== undefined
  if (!exactFields(dimensions, hasUpdate ? [...DIMENSION_FIELDS, 'update'] : DIMENSION_FIELDS)) throw new TypeError('invalid product event dimensions')
  if (hasUpdate && !validUpdateEventDiagnostic({ name, appVersion: context.appVersion, update: dimensions.update })) throw new TypeError('invalid update diagnostic')
  if (
    !exactFields(actors, ACTOR_FIELDS)
    || !ACTOR_PATTERN.test(actors.installationActor)
    || !ACTOR_PATTERN.test(actors.dailyActor)
    || !ACTOR_PATTERN.test(actors.monthlyActor)
  ) throw new TypeError('invalid anonymous product actor')
  const policy = productEventPolicy(name)
  if (
    policy === undefined
    || !policy.outcomes.has(dimensions.outcome)
    || !policy.details.has(dimensions.detail)
    || !policy.buckets.has(dimensions.bucket)
  ) {
    throw new TypeError('invalid product event dimensions')
  }
  return Object.freeze({
    name,
    ...context,
    ...actors,
    outcome: dimensions.outcome,
    detail: dimensions.detail,
    bucket: dimensions.bucket,
    ...(hasUpdate ? { update: Object.freeze({ ...dimensions.update }) } : {}),
  })
}

export function startupDurationBucket(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return 'unknown'
  if (milliseconds < 2_000) return 'under-2s'
  if (milliseconds < 5_000) return '2-5s'
  if (milliseconds < 15_000) return '5-15s'
  if (milliseconds < 60_000) return '15-60s'
  return 'over-60s'
}

export function sessionDurationBucket(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return 'under-5m'
  if (milliseconds < 5 * 60_000) return 'under-5m'
  if (milliseconds < 30 * 60_000) return '5-30m'
  if (milliseconds < 120 * 60_000) return '30-120m'
  return 'over-120m'
}

export const PRODUCT_EVENT_NAMES = Object.freeze(Object.keys(PRODUCT_EVENT_POLICY))
