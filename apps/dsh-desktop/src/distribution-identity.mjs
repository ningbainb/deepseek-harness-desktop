import { DESKTOP_UPDATE_PROVIDER } from './release-downloads.mjs'

export const DESKTOP_DISTRIBUTION_IDENTITY = Object.freeze({
  owner: 'ningbai牛逼',
  ownerSlug: DESKTOP_UPDATE_PROVIDER.owner,
  appId: 'com.ningbainb.deepseek-harness.desktop',
  installerGuid: '88abe781-9bbf-5b27-9200-c24696774d39',
  legacyInstallerGuid: '6d90015c-c2fd-5312-844b-e2226e35e28f',
  packageName: '@ningbainb/dsh-desktop',
  productName: 'DeepSeek Harness Desktop',
  profile: 'desktop',
  protocol: 'dsh-community',
  legacyProtocol: 'dsh',
  defaultHomeDirectoryName: '.dsh-community',
  updateProvider: DESKTOP_UPDATE_PROVIDER,
})

export function desktopDeepLink(path = '') {
  const normalized = String(path).replace(/^\/+/, '')
  return `${DESKTOP_DISTRIBUTION_IDENTITY.protocol}://${normalized}`
}
