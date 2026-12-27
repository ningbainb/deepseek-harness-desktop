/**
 * Host half of the dsh-web-ui-settings group. Mounts the compatibility
 * settings bridge: a loopback-default HTTP pair that serves the family
 * plugins' settings namespaces through the host settings seam, gated by the
 * user's web_settings_namespaces allowlist from settings.yaml (with the
 * built-in family fallback list). An explicit authenticated-proxy config may
 * admit exact same-origin Hosts without changing the default. The browser
 * half uses it only when the official settings scope reports the namespace
 * unavailable, so hosts whose apiproxy already exposes the namespaces never
 * touch the bridge.
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-cmdline'
import { installParticleThemeSettings } from '@linxin666/dsh-particle-theme'
import z from 'schemastery'
import { makeBridgeRoutes, type BridgeAccess } from './bridge.ts'
import { makeChatGptAuthRoutes } from './chatgpt-auth-routes.ts'
import { ChatGptAuthorizationController } from './chatgpt-auth.ts'
import { readLocalCodexAuth } from './local-codex-auth.ts'
import { mountOnce } from './mount-once.ts'
import { makeRelayRoutes, type RelayDefaultModel } from './relay-routes.ts'
import type { RelayHistory } from './core/relay-delivery.ts'
import { RELAY_CREDENTIAL_REF } from './relay-protocol.ts'
import { initializeRelayDefaultOnReady } from './relay-default-on-ready.ts'
import { makeCustomProviderKeyPreflight } from './custom-provider-key-sdk-adapter.ts'

/** Default environment variable holding the reverse-proxy shared token. */
export const DEFAULT_PROXY_TOKEN_ENV = 'DSH_WEB_UI_SETTINGS_PROXY_TOKEN'

/** Configuration for the optional authenticated same-host proxy mode. */
export interface WebUiSettingsConfig {
  /** Exact canonical host[:port] authorities a local authenticated proxy may forward. */
  trustedProxyHosts?: string[]
  /** Environment variable that carries the proxy's shared token. */
  proxyTokenEnv?: string
}

/** Loader-visible schema; the token value itself deliberately stays out of profile config. */
export const Config: z<WebUiSettingsConfig> = z.object({
  trustedProxyHosts: z.array(String).default([]),
  proxyTokenEnv: z.string().min(1).default(DEFAULT_PROXY_TOKEN_ENV),
})

/** Resolve the opt-in proxy token without putting its value in plugin config. */
export function resolveProxyAccess(
  config: WebUiSettingsConfig | undefined,
  env: NodeJS.ProcessEnv = process.env,
): BridgeAccess {
  const trustedProxyHosts = config?.trustedProxyHosts ?? []
  if (trustedProxyHosts.length === 0) return { trustedProxyHosts }
  const proxyTokenEnv = config?.proxyTokenEnv ?? DEFAULT_PROXY_TOKEN_ENV
  if (proxyTokenEnv.trim() === '') {
    throw new Error('web-ui-settings: proxyTokenEnv must not be empty')
  }
  const proxyToken = env[proxyTokenEnv]
  if (proxyToken === undefined || proxyToken === '') {
    throw new Error('web-ui-settings: trustedProxyHosts requires a non-empty ' + proxyTokenEnv + ' environment variable')
  }
  return { trustedProxyHosts, proxyToken }
}

/** Required services before the bridge routes can mount. */
export const inject = ['webServer'] as const

/**
 * Mount the settings bridge when a settings seam exists (the seam is what the
 * bridge serves, so without one there is nothing to expose).
 * @param ctx - host plugin context.
 * @param config - loopback-default bridge and authenticated-proxy config.
 */
export const apply = mountOnce('@ningbainb/dsh-client-ui-web-ui-settings', applyImpl)

export * from './relay-protocol.ts'
export { makeRelayRoutes } from './relay-routes.ts'

function applyImpl(ctx: Context, config: WebUiSettingsConfig = {}): void {
  const access = resolveProxyAccess(config)
  // Desktop's pinned aggregate predates the particle host row. Register the
  // section here; the particle bundle's guarded installer remains idempotent
  // when a newer aggregate mounts the host row itself.
  installParticleThemeSettings(ctx)
  ctx.inject(['settings'], (sctx) => {
    const settingsYamlPath = sctx.settings.documentPath ?? join(homedir(), '.dsh', 'settings.yaml')
    sctx.effect(() => {
      const disposers = makeBridgeRoutes({
        settings: sctx.settings,
        readSettingsYaml: () => {
          try {
            return readFileSync(settingsYamlPath, 'utf8')
          } catch {
            return ''
          }
        },
      }, access).map(route => sctx.webServer.register(route))
      return () => {
        for (const dispose of disposers) dispose()
      }
    }, 'web-ui-settings: settings bridge')
  })

  // DSH 0.1.6 exposes ChatGPT authorization as a host service, but ships no Web
  // settings surface for it. This bridge projects only value-free progress;
  // the official provider remains the sole reader and writer of the grant.
  ctx.inject(['authorization', 'credentials'], (authCtx) => {
    const controller = new ChatGptAuthorizationController({
      authorization: authCtx.authorization,
      credentials: authCtx.credentials,
      readLocalCodex: readLocalCodexAuth,
      onError: (error) => {
        const candidateName = error instanceof Error ? error.name : 'UnknownError'
        const name = /^[A-Za-z][A-Za-z0-9]{0,63}$/u.test(candidateName) ? candidateName : 'Error'
        const candidateCode = typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code ?? '')
          : ''
        const code = /^[A-Z][A-Z0-9_-]{0,63}$/u.test(candidateCode) ? candidateCode : ''
        authCtx.logger.warn('web-ui-settings: ChatGPT authorization failure', { name, code })
      },
    })
    authCtx.effect(() => {
      const disposers = makeChatGptAuthRoutes(controller, access)
        .map(route => authCtx.webServer.register(route))
      return () => {
        controller.dispose()
        for (const dispose of disposers) dispose()
      }
    }, 'web-ui-settings: ChatGPT authorization bridge')
  })
  // The relay route is an explicit BYOK boundary: the browser never receives
  // the credential service and the Host only returns a model list/presence.
  // It shares the settings bridge's loopback and optional authenticated-proxy
  // guard so a remote browser cannot turn this into a general secret writer.
  ctx.inject(['settings', 'credentials'], (relayCtx) => {
    relayCtx.effect(() => {
      const keyPreflight = makeCustomProviderKeyPreflight(relayCtx.credentials, access)
      const unmountKeyPreflight = relayCtx.webServer.register(keyPreflight)
      const routes = makeRelayRoutes({
        settings: relayCtx.settings,
        credentials: relayCtx.credentials,
        get diagnostics() { return relayCtx.get('desktopRelayHistory' as never, false) as RelayHistory | undefined },
        get defaultModel() { return relayCtx.get('agentDefaultModel') as RelayDefaultModel | undefined },
        get officialAccount() { return relayCtx.get('deepseekAccount') as { getState(): Promise<{ status: 'signed-out' | 'credential-stored' }> } | undefined },
        get privacyPolicy() {
          return (relayCtx.get('desktopPrivacyShield' as never, false) as {
            getConfig?: () => { network?: { strictOfflineMode?: boolean; allowedHosts?: readonly string[] } }
          } | undefined)?.getConfig?.()
        },
        onConnectError: (info) => {
          relayCtx.logger.warn('web-ui-settings: bai relay connect failed', info)
        },
      }, access)
      const disposers = routes.map(route => relayCtx.webServer.register(route))
      const unsubscribeCredential = relayCtx.on('credentials/reference-updated', ref => {
        if (ref === RELAY_CREDENTIAL_REF) routes.invalidateCredential()
      })
      const disposeLiveTariff = relayCtx.provide(
        'baiLiveTariffSource' as never,
        (provider: string, model: string) => routes.lookupModelRequestTariff(provider, model),
      )
      relayCtx.inject(['agentDefaultModel', 'deepseekAccount', 'appReady'], defaultCtx => {
        defaultCtx.effect(() => initializeRelayDefaultOnReady(defaultCtx.appReady!, async () => {
          await routes.initializeDefault()
          void routes.warmPrices()
        }, () => defaultCtx.logger.warn('web-ui-settings: bai initial default save failed')), 'web-ui-settings: first-user bai default')
      })
      return () => {
        void disposeLiveTariff()
        void unsubscribeCredential()
        keyPreflight.dispose()
        unmountKeyPreflight()
        routes.dispose()
        for (const dispose of disposers) dispose()
      }
    }, 'web-ui-settings: relay onboarding bridge')
  })
}
