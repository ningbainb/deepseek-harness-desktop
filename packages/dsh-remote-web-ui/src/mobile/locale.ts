export type MobileLanguage = 'en' | 'zh'

/** Standalone /m follows the SDK's ordered browser preference and English fallback. */
export function mobileLanguage(): MobileLanguage {
  if (typeof window !== 'undefined') {
    for (const tag of [...(navigator.languages ?? []), navigator.language]) {
      const primary = tag?.toLowerCase().split('-')[0]
      if (primary === 'en' || primary === 'zh') return primary
    }
  }
  return 'en'
}

export function subscribeMobileLanguage(listener: () => void) {
  window.addEventListener('languagechange', listener)
  return () => window.removeEventListener('languagechange', listener)
}
