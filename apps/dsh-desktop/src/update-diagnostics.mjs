// Shared, content-free update diagnostic contract for Desktop and the Worker.
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,20})?$/u
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u
const STAGES = ['check', 'download', 'verify', 'prepare', 'install', 'complete', 'unknown']
export const UPDATE_TIMEOUT_CODES = Object.freeze({
  preparation: 'UPDATE_PREPARATION_TIMEOUT',
  launch: 'UPDATE_INSTALL_LAUNCH_TIMEOUT',
})
const CODE_TYPES = {
  none: 'none',
  unknown: 'unknown',
  ECONNRESET: 'network',
  ECONNREFUSED: 'network',
  ENOTFOUND: 'network',
  EAI_AGAIN: 'network',
  ETIMEDOUT: 'timeout',
  EACCES: 'permission',
  EPERM: 'permission',
  EBUSY: 'file_busy',
  ENOSPC: 'disk_full',
  ERR_CONNECTION_RESET: 'network',
  ERR_CONNECTION_REFUSED: 'network',
  ERR_CONNECTION_CLOSED: 'network',
  ERR_NAME_NOT_RESOLVED: 'network',
  ERR_INTERNET_DISCONNECTED: 'network',
  ERR_PROXY_CONNECTION_FAILED: 'network',
  ERR_TUNNEL_CONNECTION_FAILED: 'network',
  ERR_TIMED_OUT: 'timeout',
  ERR_CONNECTION_TIMED_OUT: 'timeout',
  ERR_CERT_AUTHORITY_INVALID: 'network',
  ERR_CERT_DATE_INVALID: 'network',
  ERR_UPDATER_INVALID_RELEASE_FEED: 'metadata',
  ERR_UPDATER_INVALID_VERSION: 'metadata',
  ERR_UPDATER_NO_PUBLISHED_VERSIONS: 'metadata',
  ERR_UPDATER_CHANNEL_FILE_NOT_FOUND: 'metadata',
  ERR_UPDATER_INVALID_UPDATE_INFO: 'metadata',
  ERR_UPDATER_NO_FILES_PROVIDED: 'metadata',
  ERR_UPDATER_CHECKSUM_MISMATCH: 'checksum',
  ERR_UPDATER_INVALID_SIGNATURE: 'signature',
  ERR_UPDATER_INVALID_INSTALLER: 'metadata',
  [UPDATE_TIMEOUT_CODES.preparation]: 'prepare_timeout',
  [UPDATE_TIMEOUT_CODES.launch]: 'launch_timeout',
  ABORT_ERR: 'cancelled',
}
// Translate SDK codes to established schema 6 values accepted by deployed Workers.
const SDK_CODE_ALIASES = {
  ERR_CHECKSUM_MISMATCH: 'ERR_UPDATER_CHECKSUM_MISMATCH',
  ERR_UPDATER_NO_CHECKSUM: 'ERR_UPDATER_INVALID_UPDATE_INFO',
  ERR_UPDATER_WEB_INSTALLER_DISABLED: 'ERR_UPDATER_INVALID_INSTALLER',
  ERR_UPDATER_ZIP_FILE_NOT_FOUND: 'ERR_UPDATER_INVALID_INSTALLER',
  ERR_UPDATER_OLD_FILE_NOT_FOUND: 'ERR_UPDATER_INVALID_INSTALLER',
}
const HTTP_CODE = /^HTTP_[45]\d\d$/u
const FAILURE_TYPES = new Set([...Object.values(CODE_TYPES).filter(type => type !== 'none'), 'http', 'rate_limit'])
// Legacy unstructured messages may contain several codes. Keep their established priority.
const MESSAGE_CODES = [...Object.keys(CODE_TYPES), ...Object.keys(SDK_CODE_ALIASES)]
  .filter(code => code !== 'none' && code !== 'unknown')
  .map(code => [code, new RegExp('\\b' + code + '\\b', 'u')])
const FIELDS = ['attempt_id', 'stage', 'error_type', 'error_code', 'source_version', 'target_version', 'source', 'source_attempt', 'update_channel', 'timestamp']
export const UPDATE_DIAGNOSTIC_EVENTS = Object.freeze(['update_result', 'update_available', 'update_downloaded', 'update_install_requested', 'update_error', 'update_completed'])

export function isUpdateAttemptId(id) {
  return typeof id === 'string' && UUID.test(id)
}

export function isUpdateFailureType(type) {
  return FAILURE_TYPES.has(type)
}

function errorCodeType(code) {
  if (typeof code !== 'string') return undefined
  if (HTTP_CODE.test(code)) return code === 'HTTP_429' ? 'rate_limit' : 'http'
  return Object.hasOwn(CODE_TYPES, code) ? CODE_TYPES[code] : undefined
}

function canonicalErrorCode(code) {
  return Object.hasOwn(SDK_CODE_ALIASES, code) ? SDK_CODE_ALIASES[code] : code
}

function validErrorFields({ error_type, error_code }) {
  // Historical diagnostics could infer a category without a known machine code.
  if (error_code === 'unknown') return isUpdateFailureType(error_type)
  const expected = errorCodeType(error_code)
  return expected !== undefined && error_type === expected
}

export function validUpdateDiagnostic(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === FIELDS.length && FIELDS.every(key => Object.hasOwn(value, key))
    && isUpdateAttemptId(value.attempt_id)
    && STAGES.includes(value.stage) && validErrorFields(value)
    && typeof value.source_version === 'string' && VERSION.test(value.source_version)
    && typeof value.target_version === 'string' && (value.target_version === 'unknown' || VERSION.test(value.target_version))
    && ['github', 'configured_mirror', 'unknown'].includes(value.source)
    && Number.isInteger(value.source_attempt) && value.source_attempt >= 0 && value.source_attempt <= 100
    && ['stable', 'beta'].includes(value.update_channel)
    && typeof value.timestamp === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value.timestamp) && Number.isFinite(Date.parse(value.timestamp))
}

export function classifyUpdateError(error) {
  if (!error) return { error_type: 'none', error_code: 'none' }
  const message = String(error.message ?? error).slice(0, 16_000)
  const rawCode = canonicalErrorCode(String(error.code ?? '').toUpperCase())
  const status = error.statusCode ?? error.status
  let code = 'unknown'
  const httpStatus = Number(status)
  if (Number.isInteger(httpStatus) && httpStatus >= 400 && httpStatus <= 599) {
    code = 'HTTP_' + httpStatus
  } else if (errorCodeType(rawCode)) {
    code = rawCode
  } else {
    const http = message.match(/(?:HTTP(?:\s+error)?|status(?:\s+code)?)\s*[:=]?\s*([45]\d\d)\b/iu)
      ?? message.match(/^([45]\d\d)\s+[A-Za-z]/u)
    if (http && status == null) code = 'HTTP_' + http[1]
    else code = canonicalErrorCode(MESSAGE_CODES.find(([, pattern]) => pattern.test(message))?.[0] ?? 'unknown')
  }
  if (code !== 'unknown') return { error_type: errorCodeType(code), error_code: code }

  // These two legacy timeout messages predate their stable machine codes.
  if (/update preparation did not finish before the timeout/iu.test(message)) code = UPDATE_TIMEOUT_CODES.preparation
  else if (/update installer did not start before the launch timeout/iu.test(message)) code = UPDATE_TIMEOUT_CODES.launch
  if (code !== 'unknown') return { error_type: errorCodeType(code), error_code: code }

  let type = 'unknown'
  if (/net::ERR_/iu.test(message)) type = 'network'
  else if (/checksum|sha(?:256|512).*mismatch/iu.test(message)) type = 'checksum'
  else if (/signature|not signed|publisher/iu.test(message)) type = 'signature'
  else if (/access (?:is )?denied|permission denied/iu.test(message)) type = 'permission'
  else if (/file.*(?:in use|being used)|resource busy/iu.test(message)) type = 'file_busy'
  else if (/no space left|disk.*full/iu.test(message)) type = 'disk_full'
  else if (/timed? out|timeout/iu.test(message)) type = 'timeout'
  else if (/cancelled|canceled/iu.test(message)) type = 'cancelled'
  else if (/connection reset|network|socket hang up/iu.test(message)) type = 'network'
  return { error_type: type, error_code: code }
}

export function updateDiagnostic({ attemptId, stage, sourceVersion, targetVersion, source = 'github', sourceAttempt = 0, channel = 'stable', error, timestamp = new Date().toISOString() }) {
  const failure = classifyUpdateError(error)
  const value = {
    attempt_id: attemptId,
    stage: stage === 'download' && ['checksum', 'signature'].includes(failure.error_type) ? 'verify' : stage,
    ...failure,
    source_version: sourceVersion,
    target_version: typeof targetVersion === 'string' && VERSION.test(targetVersion) ? targetVersion : 'unknown',
    source, source_attempt: Math.min(100, Math.max(0, Math.trunc(sourceAttempt))), update_channel: channel, timestamp,
  }
  return validUpdateDiagnostic(value) ? Object.freeze(value) : undefined
}

export function validUpdateEventDiagnostic(event) {
  return UPDATE_DIAGNOSTIC_EVENTS.includes(event.name) && validUpdateDiagnostic(event.update)
    && (event.name === 'update_error' ? event.update.error_type !== 'none' : event.update.error_type === 'none')
    && (event.name === 'update_completed' ? event.update.stage === 'complete' && event.appVersion === event.update.target_version : event.appVersion === event.update.source_version)
}
