export const UPDATE_CHANNELS = Object.freeze(['stable', 'beta'])
export const DEFAULT_UPDATE_CHANNEL = 'stable'

const UPDATE_CHANNEL_SET = new Set(UPDATE_CHANNELS)
const UPDATE_METADATA_SUFFIX = Object.freeze({ win32: '', darwin: '-mac', linux: '-linux' })

export function parseUpdateChannel(value) {
  const candidate = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return UPDATE_CHANNEL_SET.has(candidate) ? candidate : undefined
}

/** Normalise persisted or externally supplied channel state without opting existing users into beta. */
export function normalizeUpdateChannel(value, fallback = DEFAULT_UPDATE_CHANNEL) {
  return parseUpdateChannel(value) ?? parseUpdateChannel(fallback) ?? DEFAULT_UPDATE_CHANNEL
}

export function updaterChannelFor(channel) {
  return normalizeUpdateChannel(channel) === 'beta' ? 'beta' : 'latest'
}

export function updaterMetadataFileFor(channel, platform = 'win32') {
  if (!Object.hasOwn(UPDATE_METADATA_SUFFIX, platform)) throw new TypeError(`unsupported updater platform: ${platform}`)
  return `${updaterChannelFor(channel)}${UPDATE_METADATA_SUFFIX[platform]}.yml`
}

export function updateChannelConfiguration(channel) {
  const normalized = normalizeUpdateChannel(channel)
  return Object.freeze({
    channel: normalized,
    updaterChannel: updaterChannelFor(normalized),
    allowPrerelease: normalized === 'beta',
    // Changing metadata channels must never turn a lower Stable release into an automatic downgrade.
    allowDowngrade: false,
  })
}
