const productPrefix = 'DeepSeek-Harness-Desktop'
const setupPrefix = productPrefix + '-Setup'
const setupExtension = '.exe'
const setupSuffix = '-x64' + setupExtension
const blockmapSuffix = '.blockmap'
const macInstallerSuffix = '-arm64.dmg'
const macUpdaterSuffix = '-arm64.zip'
const linuxInstallerSuffix = '-amd64.deb'
const linuxLegacySuffix = '-x86_64.AppImage'

export const nativeDistributionReceipts = Object.freeze({
  darwin: 'distribution-artifacts-macos-arm64.json',
  linux: 'distribution-artifacts-linux-x64.json',
})

const stableVersion = '\\d+\\.\\d+\\.\\d+'
const candidateVersion = stableVersion + '(?:-[0-9A-Za-z.-]+)?'
const escapeDots = value => value.replaceAll('.', '\\.')
const setupPattern = version => setupPrefix + '-' + version + escapeDots(setupSuffix)
const windowsSetup = new RegExp('^' + setupPattern(candidateVersion) + '$', 'u')
const stableSetups = new RegExp(setupPattern('(' + stableVersion + ')'), 'gu')
const archiveSuffixes = [macInstallerSuffix, macUpdaterSuffix, linuxInstallerSuffix, linuxLegacySuffix]
const archiveExtensions = archiveSuffixes.map(suffix => escapeDots(suffix.slice(suffix.lastIndexOf('.'))))
const distributionArchive = new RegExp('^' + productPrefix + '-.*(?:' + archiveExtensions.join('|') + ')$', 'u')
const generatedArchive = new RegExp(
  '^' + productPrefix + '-' + candidateVersion + '(?:' + archiveSuffixes.map(escapeDots).join('|') +
  ')(?:' + escapeDots(blockmapSuffix) + ')?$', 'u',
)

export function desktopDistributionLayout(version) {
  const base = productPrefix + '-' + version
  const setup = setupPrefix + '-' + version + setupSuffix
  const deb = base + linuxInstallerSuffix
  return {
    win32: {
      arch: 'x64', installer: setup, updater: setup, blockmap: windowsSetupBlockmapName(setup),
      diagnosticInstallerGlob: setupPrefix + '-*' + setupExtension,
    },
    darwin: {
      arch: 'arm64',
      installer: base + macInstallerSuffix,
      updater: base + macUpdaterSuffix,
      receipt: nativeDistributionReceipts.darwin,
    },
    linux: {
      arch: 'x64',
      installer: deb,
      updater: deb,
      legacyInstaller: base + linuxLegacySuffix,
      receipt: nativeDistributionReceipts.linux,
    },
  }
}

export function isWindowsSetupInstaller(name) {
  return windowsSetup.test(name)
}

export function windowsSetupBlockmapName(installer) {
  return installer + blockmapSuffix
}

export function isWindowsSetupBlockmap(name) {
  // Match every Windows Setup blockmap candidate in the upload list.
  const lowercase = name.toLowerCase()
  return lowercase.startsWith(setupPrefix.toLowerCase() + '-') && lowercase.endsWith(setupExtension + blockmapSuffix)
}

export function isDesktopDistributionArchive(name) {
  return distributionArchive.test(name)
}

export function isGeneratedDesktopDistributionArchive(name) {
  return generatedArchive.test(name)
}

export function stableWindowsInstallerVersions(text) {
  return Array.from(text.matchAll(stableSetups), match => match[1])
}
