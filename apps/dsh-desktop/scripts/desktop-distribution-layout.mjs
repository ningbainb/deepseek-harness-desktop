const productPrefix = 'DeepSeek-Harness-Desktop'
const setupPrefix = `${productPrefix}-Setup`
const setupSuffix = '-x64.exe'
const stableSetups = new RegExp(`${setupPrefix}-(\\d+\\.\\d+\\.\\d+)${setupSuffix.replaceAll('.', '\\.')}`, 'gu')
const distributionArchive = new RegExp(`^${productPrefix}-.*\\.(?:deb|AppImage|dmg|zip)$`, 'u')

export function desktopDistributionLayout(version) {
  const base = `${productPrefix}-${version}`
  const setup = `${setupPrefix}-${version}${setupSuffix}`
  const deb = `${base}-amd64.deb`
  return {
    win32: { arch: 'x64', installer: setup, updater: setup },
    darwin: {
      arch: 'arm64',
      installer: `${base}-arm64.dmg`,
      updater: `${base}-arm64.zip`,
      receipt: 'distribution-artifacts-macos-arm64.json',
    },
    linux: {
      arch: 'x64',
      installer: deb,
      updater: deb,
      legacyInstaller: `${base}-x86_64.AppImage`,
      receipt: 'distribution-artifacts-linux-x64.json',
    },
  }
}

export function isDesktopDistributionArchive(name) {
  return distributionArchive.test(name)
}

export function stableWindowsInstallerVersions(text) {
  return Array.from(text.matchAll(stableSetups), match => match[1])
}
