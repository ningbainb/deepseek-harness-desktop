import type { Context } from '@deepseek-ai/cordis'

export interface DesktopCredentialStorage {
  seal(scope: string, value: unknown): unknown
  open(scope: string, envelope: unknown): unknown
}

export function desktopCredentialStorage(ctx: Context): DesktopCredentialStorage | undefined {
  const host = ctx as unknown as { get?: (key: string) => unknown }
  return host.get?.('desktopCredentialStorage') as DesktopCredentialStorage | undefined
}

export function isDesktopCredentialEnvelope(value: unknown): boolean {
  return typeof value === 'object' && value !== null
    && 'format' in value && value.format === 'dsh-desktop-credentials'
}

export function openDesktopCredentialEnvelope(
  storage: DesktopCredentialStorage | undefined, scope: string, envelope: unknown,
): unknown {
  if (storage === undefined) throw new Error('Desktop credential data requires the Desktop credential store')
  return storage.open(scope, envelope)
}
