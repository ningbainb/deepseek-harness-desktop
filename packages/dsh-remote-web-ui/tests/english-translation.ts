import { en } from '../src/client/locales.ts'
import type { TranslateNS } from '../src/client/slot-contracts.ts'

const messages: Readonly<Record<string, string>> = en

export const t: TranslateNS<'remote'> = (key, params) => {
  let text = messages[key] ?? key
  for (const [name, value] of Object.entries(params ?? {})) {
    text = text.replaceAll(`{${name}}`, String(value))
  }
  return text
}
