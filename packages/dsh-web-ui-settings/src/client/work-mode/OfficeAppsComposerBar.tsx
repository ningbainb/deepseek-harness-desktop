import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { SessionSnapshot } from '@deepseek-ai/dsh-api-session-controller/client'
import { IconDeliverDocRegular, Tooltip, type OfficeDraftFeedback } from '../settings-sdk-adapter.ts'
import { BriefcaseIcon } from './ConnectorIcon.tsx'
import { OfficeAppsModal } from './OfficeAppsModal.tsx'
import type { WorkModeLocaleKey } from './locales.ts'
import { officeAppsStore } from './office-apps-store.ts'
import css from './work-mode.module.css'

type StarterSession = Pick<SessionSnapshot, 'blank' | 'running' | 'awaitingFirstTurn'>
const useNoSession = () => undefined

export interface OfficeAppsComposerTriggerProps {
  t: (key: WorkModeLocaleKey) => string
  locale: 'zh' | 'en'
  isBlankSession?: boolean
  draftFeedback?: OfficeDraftFeedback
  useSession?: (select: (session: StarterSession) => boolean) => boolean | undefined
  onOpenExtensions: () => void
  onOpenExternalUrl: (url: string) => void
  onRunPrompt: (prompt?: string) => void
}

export function OfficeAppsComposerTrigger({
  t,
  locale,
  isBlankSession = true,
  draftFeedback,
  useSession = useNoSession,
  onOpenExtensions,
  onOpenExternalUrl,
  onRunPrompt,
}: OfficeAppsComposerTriggerProps) {
  const store = useSyncExternalStore(officeAppsStore.subscribe, officeAppsStore.getSnapshot, officeAppsStore.getSnapshot)
  const inOffice = store.experienceMode === 'office'
  const showStarters = useSession(session => session.blank && !session.running && !session.awaitingFirstTurn) ?? isBlankSession
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [dockTarget, setDockTarget] = useState<Element | null>(null)

  const cancelTemplate = draftFeedback?.cancelTemplate
  useEffect(() => {
    if (inOffice) officeAppsStore.ensureLoaded()
    else cancelTemplate?.()
  }, [inOffice, cancelTemplate])

  useLayoutEffect(() => {
    const btn = triggerRef.current
    const root = btn?.closest('[data-composer-card]')?.parentElement
    const dock = root?.querySelector(':scope > [data-composer-dock]') ?? root?.querySelector('[data-composer-dock]') ?? null
    if (dock !== dockTarget) setDockTarget(dock)
  })

  if (!inOffice) return null

  const connected = (store.snapshot?.items ?? []).filter(i => i.config.enabled && i.status === 'connected')
  const firstName = connected[0]?.entry.name[locale]
  const label = connected.length === 0
    ? t('officeAppsButton')
    : connected.length === 1
      ? t('officeAppsConnectedOne').replace('{name}', firstName!)
      : t('officeAppsConnectedMany')
          .replace('{name}', firstName!)
          .replace('{more}', String(connected.length - 1))
          .replace('{total}', String(connected.length))

  const accessibleName = connected.length ? `${t('officeAppsButton')} · ${label}` : label
  const tooltipLabel = connected.length > 1
    ? `${t('officeAppsButton')} · ${connected.map(c => c.entry.name[locale]).join(' / ')}`
    : accessibleName

  const starterNode = <div className={css.starterGroup}>
    {draftFeedback && <OfficeDraftBar feedback={draftFeedback} t={t} />}
    <OfficeStarterDock
      t={t}
      locale={locale}
      isBlankSession={showStarters}
      onRunPrompt={onRunPrompt}
    />
  </div>

  return <>
    <Tooltip label={tooltipLabel} side="top" delayMs={450} portal>
      <button
        ref={triggerRef}
        type="button"
        className={css.composerTriggerBtn}
        data-dsh-office-apps-trigger
        data-connected={connected.length > 0 ? 'true' : undefined}
        aria-label={accessibleName}
        aria-haspopup="dialog"
        onClick={() => officeAppsStore.openCatalog()}
      >
        <BriefcaseIcon size={15} />
      </button>
    </Tooltip>

    {dockTarget ? createPortal(starterNode, dockTarget) : null}

    <OfficeAppsModal
      t={t}
      locale={locale}
      onOpenExtensions={onOpenExtensions}
      onOpenExternalUrl={onOpenExternalUrl}
      onRunPrompt={onRunPrompt}
    />
  </>
}

const draftMessages = {
  existing: 'officeDraftExisting',
  filled: 'officeDraftFilled',
  busy: 'officeDraftBusy',
  unavailable: 'officeDraftUnavailable',
} as const

function OfficeDraftBar({ feedback, t }: { feedback: OfficeDraftFeedback; t: OfficeAppsComposerTriggerProps['t'] }) {
  const draft = useSyncExternalStore(feedback.subscribe, feedback.getSnapshot, feedback.getSnapshot)
  if (!draft) return null
  return <div className={css.draftBar} data-office-draft={draft.kind}>
    <span role="status">{t(draftMessages[draft.kind])}</span>
    {draft.append && <button type="button" className={css.starterPill} data-active="true"
      onClick={draft.append}>{t('officeDraftAppend')}</button>}
    {draft.back && <button type="button" className={css.starterPill}
      onClick={draft.back}>{t('officeDraftBack')}</button>}
    <button type="button" className={css.starterPill}
      onClick={draft.dismiss}>{t(draft.append ? 'officeDraftEdit' : 'close')}</button>
  </div>
}

export interface OfficeStarterDockProps {
  t: (key: WorkModeLocaleKey) => string
  locale: 'zh' | 'en'
  isBlankSession: boolean
  onRunPrompt: (prompt?: string) => void
}

export function OfficeStarterDock({
  t,
  locale,
  isBlankSession,
  onRunPrompt,
}: OfficeStarterDockProps) {
  const store = useSyncExternalStore(officeAppsStore.subscribe, officeAppsStore.getSnapshot, officeAppsStore.getSnapshot)

  useEffect(() => {
    if (isBlankSession && store.experienceMode === 'office') {
      officeAppsStore.ensureLoaded()
    }
  }, [isBlankSession, store.experienceMode])

  if (!isBlankSession || store.experienceMode !== 'office') return null

  const connectedItems = (store.snapshot?.items ?? [])
    .filter(i => i.config.enabled && i.status === 'connected' && i.entry.examples.length > 0)
    .slice(0, 3)

  return <div className={css.starterDock} data-dsh-office-starter-dock>
    {connectedItems.map((item) => {
      const example = item.entry.examples[0]
      return <button
        key={item.entry.id}
        type="button"
        className={css.starterPill}
        data-starter-connector={item.entry.id}
        onClick={() => onRunPrompt(example.prompt[locale])}
      >
        <span className={css.statusDot} data-state="connected" aria-hidden="true" />
        <span>{example.title[locale]}</span>
      </button>
    })}
    <Tooltip label={t('localDocStarterTip')} side="bottom" delayMs={350} maxWidth={260} portal>
      <button
        type="button"
        className={css.starterPill}
        data-starter-local-doc="true"
        onClick={() => onRunPrompt(t('localDocStarterPrompt'))}
      >
        <span className={css.starterIcon} aria-hidden="true">
          <IconDeliverDocRegular size={14} />
        </span>
        <span>{t('localDocStarterChip')}</span>
      </button>
    </Tooltip>
    <Tooltip label={t('compareDocStarterTip')} side="bottom" delayMs={350} maxWidth={260} portal>
      <button
        type="button"
        className={css.starterPill}
        data-starter-compare-doc="true"
        onClick={() => onRunPrompt(t('compareDocStarterPrompt'))}
      >
        <span className={css.starterIcon} aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
            <rect x="1.5" y="2" width="13" height="12" rx="2" />
            <path d="M8 2v12M3.5 8h2.5m4 0h2.5m-1.25-1.25v2.5" />
          </svg>
        </span>
        <span>{t('compareDocStarterChip')}</span>
      </button>
    </Tooltip>
    <Tooltip label={connectedItems.length > 0 ? t('manageOfficeAppsTip') : t('connectOfficeAppsTip')} side="bottom" delayMs={350} maxWidth={260} portal>
      <button
        type="button"
        className={css.starterPill}
        data-starter-manage-office="true"
        onClick={() => officeAppsStore.openCatalog()}
      >
        <span className={css.starterIcon} aria-hidden="true">
          <BriefcaseIcon size={13} />
        </span>
        <span>{connectedItems.length > 0 ? t('manageOfficeAppsChip') : t('connectOfficeAppsChip')}</span>
      </button>
    </Tooltip>
  </div>
}
