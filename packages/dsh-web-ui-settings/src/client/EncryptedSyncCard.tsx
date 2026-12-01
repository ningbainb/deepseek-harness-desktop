import { useState, useSyncExternalStore } from 'react'
import type {} from '@ningbainb/dsh-client-ui-model-preferences/client'
import type { Context } from './settings-sdk-adapter.ts'
import styles from './encrypted-sync.module.css'

const name = 'dshsync'
const copy = {
  en: {
    title: 'Encrypted backup and restore',
    description: 'Save memory, verified scripts from this conversation, and private apps to your WebDAV or S3 storage.',
    open: 'Open backup window',
    close: 'Hide',
    unavailable: 'Open this action from an owner conversation in the Desktop app.',
  },
  zh: {
    title: '加密备份与恢复',
    description: '通过自己的 WebDAV 或 S3 存储备份记忆、当前会话的已验证剧本和私人小应用。',
    open: '打开备份窗口',
    close: '隐藏',
    unavailable: '请在桌面客户端的所有者会话中打开此功能。',
  },
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { dshsync: keyof typeof copy.en }
}

type Desktop = { openEncryptedSync?: (sessionId: string) => Promise<boolean> }
type CardProps = {
  subscribe(listener: () => void): () => void
  visible(): boolean
  hide(): void
  launch(): Promise<boolean>
  t(key: keyof typeof copy.en): string
}

function EncryptedSyncCard({ subscribe, visible, hide, launch, t }: CardProps) {
  const shown = useSyncExternalStore(subscribe, visible, visible)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!shown) return null
  return <section className={styles.card} aria-label={t('title')} data-dsh-encrypted-sync-card>
    <div><strong>{t('title')}</strong><p>{t('description')}</p></div>
    <div className={styles.actions}>
      <button type="button" disabled={pending} onClick={async () => {
        setPending(true)
        setFailed(false)
        try { setFailed(await launch() !== true) }
        catch { setFailed(true) }
        finally { setPending(false) }
      }}>{t('open')}</button>
      <button type="button" onClick={() => { setFailed(false); hide() }}>{t('close')}</button>
    </div>
    {failed && <p role="alert">{t('unavailable')}</p>}
  </section>
}

export function installEncryptedSyncCommand(ctx: Context): void {
  const desktop = (window as Window & { dshDesktop?: Desktop }).dshDesktop
  if (typeof desktop?.openEncryptedSync !== 'function') return
  const listeners = new Set<() => void>()
  let shown: string | undefined
  function show(id?: string) {
    shown = id
    for (const listener of listeners) listener()
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }
  ctx.effect(() => ctx.locale.register(name, copy), 'encrypted backup translations')
  const t = ctx.locale.bind(name)
  ctx.effect(() => ctx.commandUi.register({
    name,
    label: () => t('title'),
    description: () => t('description'),
    available: session => Boolean(session.sessionId),
    ui: { kind: 'action', run: session => {
      if (session.sessionId) show(session.sessionId)
    } },
  }), 'encrypted backup command')
  ctx.effect(() => ctx.inputTriggers.registerSource({
    trigger: '/', name: 'dshsync-local-arguments', candidates: async () => [], onPick: () => undefined,
    async matchEnter(session, line) {
      if (!/^\/dshsync\s+\S/iu.test(line)) return
      // Keep accidental inline arguments out of the model and the command transcript.
      return {
        claim: {
          name, token: '/dshsync ',
          async submit() {
            show(session.sessionId)
            return { kind: 'success' }
          },
        },
      }
    },
  }), 'encrypted backup inline privacy')
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: name, locale: name,
    inject: sessionId => ({
      subscribe,
      visible: () => shown === sessionId,
      hide: () => show(),
      launch: () => desktop.openEncryptedSync!(sessionId),
    }),
  }, EncryptedSyncCard))
}
