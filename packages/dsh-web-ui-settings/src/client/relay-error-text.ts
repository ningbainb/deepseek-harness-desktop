import type { RelayLocaleKey } from './locales.ts'

/** Map closed-set relay error codes to localized copy without leaking server details. */
export function relayErrorText(
  code: string | undefined,
  t: (key: RelayLocaleKey) => string,
  fallbackKey: RelayLocaleKey = 'errorGeneric',
): string {
  switch (code) {
    case 'invalid-key': return t('errorInvalidKey')
    case 'offline-mode': return t('errorOfflineMode')
    case 'relay-auth': return t('errorRelayAuth')
    case 'relay-account-quota': return t('errorRelayCredit')
    case 'relay-key-quota': return t('keyQuota')
    case 'relay-permission': return t('keyPermission')
    case 'relay-rate-limit': return t('errorRelayRateLimit')
    case 'configuration-changed': return t('errorRelayChanged')
    case 'relay-malformed-response':
    case 'relay-response-too-large': return t('errorRelayResponse')
    case 'relay-server':
    case 'relay-http': return t('errorRelayServer')
    case 'relay-unreachable':
    case 'unreachable': return t('errorRelayUnavailable')
    case 'no-models': return t('errorNoModels')
    case 'credential-save-failed':
    case 'credential-rollback-failed':
    case 'credential-delete-failed': return t('errorCredential')
    case 'credential-unavailable': return t('errorCredentialUnavailable')
    case 'not-configured': return t('errorNotConfigured')
    case 'settings-save-failed':
    case 'default-save-failed': return t('errorSettings')
    case 'busy': return t('errorBusy')
    case 'forbidden': return t('errorForbidden')
    default: return t(fallbackKey)
  }
}
