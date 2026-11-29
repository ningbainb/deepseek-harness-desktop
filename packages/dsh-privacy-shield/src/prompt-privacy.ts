import { homedir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'

import { scanDlp, redactDlp } from './core/dlp-scanner.ts'

interface Selection { provider: string; model: string }

export function foldHome(text: string, home: string): string {
  if (!home || home === '/') return text
  const variants = [home, home.replaceAll('\\', '/'), JSON.stringify(home).slice(1, -1)]
  const escaped = variants.map(value => value.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, '\\$&'))
  const prefix = new RegExp('(^|[\\s"\\x27(=:])(?:' + escaped.join('|') + ')(?=$|[\\\\/\\s"\\x27)])', home.includes('\\') ? 'gi' : 'g')
  return text.replace(prefix, '$1~')
}

function loopback(ctx: Context, selection?: Selection): boolean {
  if (!selection) return false
  const provider = ctx.get('llm')?.listConfigurableProviders().find(p => p.provider === selection.provider)
  if (!provider) return false
  const descriptor = ctx.get('settings')?.describe({ redactSecrets: true }).find(s => s.ns === provider.settingsNs)
  let profile: unknown = descriptor?.value
  for (const key of provider.settingsPath) {
    profile = profile && typeof profile === 'object' ? Reflect.get(profile, key) : undefined
  }
  const base: unknown = profile && typeof profile === 'object' ? Reflect.get(profile, 'baseURL') : undefined
  const endpoint = base ?? (provider.baseURLEnv?.length ? undefined : provider.defaultBaseURL)
  if (typeof endpoint !== 'string') return false
  try {
    const url = new URL(endpoint)
    return ['http:', 'https:'].includes(url.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  } catch { return false }
}

export function createOutboundPromptDlp(ctx: Context) {
  return {
    prepare(selection: Selection, texts: readonly string[]): readonly string[] | undefined {
      const policy = ctx.desktopPrivacyShield.getConfig().dlp
      if (policy.mode === 'off' || (policy.bypassForLoopbackModels && loopback(ctx, selection))) return texts
      const findings = texts.map(text => scanDlp(text, policy.rules))
      if (findings.every(hits => hits.length === 0)) return texts
      // These requests have no reviewed original-send grant. The replacement
      // map is short-lived and never enters a request, UI response or audit.
      if (policy.mode !== 'reversible-redact') return undefined
      const replacements = new Map<string, string>()
      return texts.map((text, index) => redactDlp(text, findings[index]!, replacements))
    },
  }
}

export async function isSessionLoopback(ctx: Context, sessionId: string): Promise<boolean> {
  const controller = (ctx as unknown as { get(key: string): unknown }).get('sessionController') as
    { resolveAgent(id: string): Promise<{agent?: {model: {current(): Selection | undefined}}}> } | undefined
  return loopback(ctx, (await controller?.resolveAgent(sessionId))?.agent?.model.current())
}

export function installPromptPrivacy(ctx: Context): void {
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const result = await next()
    if (!ctx.desktopPrivacyShield.getConfig().environment.foldUserHomeInPrompts ||
        loopback(ctx, context.modelSelection ?? context.agent?.model.current())) return result
    for (const entry of result.contexts) entry.text = foldHome(entry.text, homedir())
    return result
  }, { prepend: true })
}
