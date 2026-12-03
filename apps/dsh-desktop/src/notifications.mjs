import { normalizeDeepLink } from './deep-links.mjs'
import { directStartupFallbackCopy } from './repair-state.mjs'

export const NOTIFICATION_CATEGORIES = Object.freeze([
  'plugin-recovery',
  'approval',
  'session',
  'preset',
  'task',
  'run',
  'update',
])

const CATEGORY_SET = new Set(NOTIFICATION_CATEGORIES)
const ID_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,127}$/u

export function builtinsFallbackNotification(fingerprint = 'unknown', reason = 'full-retry-failed') {
  const suffix = typeof fingerprint === 'string' && /^[a-f0-9]{64}$/u.test(fingerprint)
    ? fingerprint.slice(0, 16)
    : 'unknown'
  const copy = directStartupFallbackCopy(reason)
  return Object.freeze({
    category: 'plugin-recovery',
    id: `plugin-recovery:builtins:${suffix}`,
    title: copy.heading,
    body: copy.notificationBody,
  })
}

export function sessionRecoveryNotification(skippedCount = 1) {
  const count = Number.isSafeInteger(skippedCount) && skippedCount > 0
    ? Math.min(skippedCount, 1_000_000)
    : 1
  return Object.freeze({
    category: 'session',
    id: 'session:recovery:' + count,
    title: '有 ' + count + ' 个历史会话暂时无法读取',
    body: '其他历史会话仍可使用；原始会话文件未被修改。',
  })
}

export function normalizeDesktopNotification(value, protocol = 'dsh') {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('invalid desktop notification')
  }
  const allowed = new Set(['category', 'id', 'title', 'body', 'deepLink'])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new TypeError(`desktop notification contains unsupported field ${key}`)
  }
  if (!CATEGORY_SET.has(value.category) || typeof value.id !== 'string' || !ID_PATTERN.test(value.id)) {
    throw new TypeError('desktop notification category or id is invalid')
  }
  const title = typeof value.title === 'string' ? value.title.trim() : ''
  const body = typeof value.body === 'string' ? value.body.trim() : ''
  if (title.length === 0 || title.length > 160 || body.length === 0 || body.length > 1_000) {
    throw new TypeError('desktop notification title or body is invalid')
  }
  const deepLink = value.deepLink === undefined ? undefined : normalizeDeepLink(value.deepLink, protocol)
  return Object.freeze({
    category: value.category,
    id: value.id,
    title,
    body,
    ...(deepLink === undefined ? {} : { deepLink }),
  })
}

export class DesktopNotificationService {
  constructor({
    showNative,
    isForeground = () => false,
    routeDeepLink = async () => {},
    now = () => Date.now(),
    minimumIntervalMs = 15_000,
    protocol = 'dsh',
  } = {}) {
    if (typeof showNative !== 'function') throw new TypeError('notification service requires a native presenter')
    this.showNative = showNative
    this.isForeground = isForeground
    this.routeDeepLink = routeDeepLink
    this.now = now
    this.minimumIntervalMs = minimumIntervalMs
    this.protocol = protocol
    this.ids = new Map()
    this.categories = new Map()
    this.pendingIds = new Map()
    this.pendingCategories = new Map()
  }

  async show(value, { force = false } = {}) {
    const notification = normalizeDesktopNotification(value, this.protocol)
    // Wait only for presenters that can affect this notification's admission.
    // Recheck after each wait so an unsuccessful presentation leaves room for a retry.
    let pending
    while ((pending = this.pendingIds.get(notification.id) ?? this.pendingCategories.get(notification.category))) {
      await pending
    }
    const now = this.now()
    if (!force && this.isForeground()) return Object.freeze({ shown: false, reason: 'foreground' })
    if (this.ids.has(notification.id)) return Object.freeze({ shown: false, reason: 'duplicate' })
    const lastCategory = this.categories.get(notification.category)
    if (lastCategory !== undefined && now - lastCategory < this.minimumIntervalMs) {
      return Object.freeze({ shown: false, reason: 'rate-limited' })
    }
    const { promise, resolve } = Promise.withResolvers()
    this.pendingIds.set(notification.id, promise)
    this.pendingCategories.set(notification.category, promise)
    try {
      const shown = await this.showNative({
        category: notification.category,
        id: notification.id,
        title: notification.title,
        body: notification.body,
        onClick: notification.deepLink === undefined
          ? undefined
          : () => { void this.routeDeepLink(notification.deepLink) },
      })
      if (shown !== true) return Object.freeze({ shown: false, reason: 'unsupported' })
      const presentedAt = this.now()
      this.ids.set(notification.id, presentedAt)
      this.categories.set(notification.category, presentedAt)
      if (this.ids.size > 512) this.ids.delete(this.ids.keys().next().value)
      return Object.freeze({ shown: true })
    } finally {
      this.pendingIds.delete(notification.id)
      this.pendingCategories.delete(notification.category)
      resolve()
    }
  }
}
