import { useEffect, useRef, useState } from 'react'
import {
  Button, IconChevronDownOutlineMedium, IconPlusOutlineMedium, IconFollowsystemOutlineMedium,
  IconTrashOutlineMedium, Input, Modal, StateDot, Tooltip,
  type TranslateNS,
} from './slot-contracts.ts'
import type { DshHostCatalog } from '../hosts/contract.ts'
import css from './dsh-hosts.module.css'

type HostProps = { t: TranslateNS<'remote'> }
const platformNames: Readonly<Record<string, string>> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }
type HostError = 'invalid' | 'capacity' | 'unavailable' | 'forbidden'
async function request(action?: Record<string, string>, signal?: AbortSignal): Promise<DshHostCatalog> {
  const response = await fetch('/api/remote/dsh-hosts', action
    ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(action), signal }
    : { signal })
  const data = await response.json()
  if (!response.ok) throw new Error(data.code)
  return data as DshHostCatalog
}
function errorCode(cause: unknown): HostError {
  const code = cause instanceof Error ? cause.message : ''
  return code === 'invalid' || code === 'capacity' || code === 'forbidden' ? code : 'unavailable'
}

function HostDialog({ t, close }: HostProps & { close(): void }) {
  const registerSummary = useRef<HTMLElement>(null)
  const [registerOpen, setRegisterOpen] = useState(false)
  const [catalog, setCatalog] = useState<DshHostCatalog>()
  const [error, setError] = useState<HostError>()
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [confirmId, setConfirmId] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void request(undefined, controller.signal).then(setCatalog, cause => { if (!controller.signal.aborted) setError(errorCode(cause)) })
    return () => controller.abort()
  }, [])
  const update = async (action: Record<string, string>) => {
    setBusy(true); setError(undefined)
    try {
      setCatalog(await request(action))
      if (action.action === 'register') {
        setName('')
        setUrl('')
        setRegisterOpen(false)
      }
      registerSummary.current?.focus()
      setConfirmId('')
    } catch (cause) { setError(errorCode(cause)) }
    finally { setBusy(false) }
  }
  return (
    <Modal open onClose={close} title={t('host.title')} closeLabel={t('host.close')}
      className={css.dialog} contentClassName={css.content}>
      {error && <p className={css.error} role="alert">{t(`host.error.${error}`)}</p>}
      {!catalog && !error && <p className={css.note} role="status">{t('host.loading')}</p>}
      {catalog && <>
        <ul className={css.list}>
          {catalog.hosts.map(host => {
            const current = host.id === catalog.currentHostId
            const confirming = host.id === confirmId
            const removeLabel = t(confirming ? 'host.confirmRemoveName' : 'host.removeName', { name: host.name })
            return (
              <li key={host.id} className={css.row}>
                <div className={css.identity}>
                  <strong>{host.name}</strong>
                  <span>{host.kind === 'local' ? [platformNames[host.platform ?? ''] ?? host.platform, host.version && t('host.runtimeVersion', { version: host.version })].filter(Boolean).join(' · ') : host.endpoint}</span>
                </div>
                <span className={css.status}>
                  <StateDot state={current ? 'done' : 'idle'} />
                  {t(current ? 'host.current' : 'host.offline')}
                </span>
                {host.kind === 'remote' && <Button size="sm" disabled={busy}
                  className={confirming ? css.confirm : css.iconButton} aria-label={removeLabel} title={removeLabel}
                  onClick={() => confirming ? void update({ action: 'remove', id: host.id }) : setConfirmId(host.id)}>
                  {confirming ? t('host.confirmRemove') : <IconTrashOutlineMedium size={14} aria-hidden="true" />}
                </Button>}
              </li>
            )
          })}
        </ul>
        <details className={css.details} open={registerOpen} onToggle={event => setRegisterOpen(event.currentTarget.open)}>
          <summary ref={registerSummary} tabIndex={0}>
            <IconPlusOutlineMedium size={14} aria-hidden="true" />{t('host.add')}
            <IconChevronDownOutlineMedium className={css.chevron} size={12} aria-hidden="true" />
          </summary>
          {registerOpen && <form className={css.form} onSubmit={event => {
            event.preventDefault()
            if (!busy) void update({ action: 'register', name, endpoint: url })
          }}>
            <p className={css.note}>{t('host.limits')}</p>
            <label>{t('host.name')}
              <Input required maxLength={80} value={name} onChange={event => setName(event.target.value)} />
            </label>
            <label>{t('host.address')}
              <Input required type="url" placeholder="https://host.example" maxLength={512}
                value={url} onChange={event => setUrl(event.target.value)} />
            </label>
            <Button variant="primary" size="sm" disabled={busy} type="submit">{t('host.save')}</Button>
          </form>}
        </details>
      </>}
    </Modal>
  )
}

export function DshHostSelector({ t, showLabel = false }: HostProps & { showLabel?: boolean }) {
  const [open, setOpen] = useState(false)
  return <>
    <Tooltip label={t('host.entry')} side="bottom" portal delayMs={350} disabled={open || showLabel}>
      <Button size="sm" className={showLabel ? css.labeledTrigger : css.iconButton}
        data-dsh-host-selector aria-label={t('host.entry')} aria-haspopup="dialog" aria-expanded={open}
        onClick={() => setOpen(true)}>
        <IconFollowsystemOutlineMedium size={16} aria-hidden="true" />
        {showLabel && t('host.entry')}
      </Button>
    </Tooltip>
    {open && <HostDialog t={t} close={() => setOpen(false)} />}
  </>
}
