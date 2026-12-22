/**
 * Hosts tab: the host table with search (debounced through listHosts),
 * add/edit/delete/test actions, ~/.ssh/config import, and a connect action
 * that hands the alias to the terminal tab via onConnect.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { SshApi } from '../api.ts'
import type { ConfirmedHostKey, SshHostSummary, TestResult } from '../../protocol.ts'
import { errorMessage, tt } from './helpers.ts'
import { HostFormDialog } from './HostFormDialog.tsx'
import css from './panel.module.css'

/** Hosts tab props. */
export interface HostsTabProps {
  api: SshApi
  /** Connect the given alias in the terminal tab. */
  onConnect: (alias: string) => void
}

/** The host-form dialog invocation. */
type DialogState = { mode: 'create' } | { mode: 'edit'; host: SshHostSummary }

/** The hosts table plus its toolbar and dialogs. */
export function HostsTab({ api, onConnect }: HostsTabProps) {
  const [hosts, setHosts] = useState<SshHostSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [readFailed, setReadFailed] = useState(false)
  const [search, setSearch] = useState('')
  const [testingAlias, setTestingAlias] = useState<string | null>(null)
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({})
  const [importing, setImporting] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [dialog, setDialog] = useState<DialogState | null>(null)
  const seqRef = useRef(0)
  const desktop = globalThis.location?.protocol === 'dsh-runtime:' && globalThis.location.hostname === 'app'

  const load = useCallback(async (query?: string): Promise<void> => {
    const seq = ++seqRef.current
    try {
      const list = await api.listHosts(query)
      if (seq !== seqRef.current) return
      setReadFailed(false)
      setHosts(list)
      setError(null)
    } catch (cause) {
      if (seq !== seqRef.current) return
      setReadFailed(true)
      setError(desktop ? tt('hosts.readFailed') : errorMessage(cause))
    }
  }, [api, desktop])

  // Debounced search: every keystroke re-filters through the API.
  useEffect(() => {
    if (!search.trim()) {
      void load()
      return
    }
    const timer = setTimeout(() => {
      void load(search.trim())
    }, 300)
    return () => { clearTimeout(timer) }
  }, [search, load])

  const runTest = async (alias: string, confirmation?: ConfirmedHostKey): Promise<void> => {
    setTestingAlias(alias)
    try {
      const result = confirmation ? await api.testHost(alias, confirmation) : await api.testHost(alias)
      setTestResults(prev => ({ ...prev, [alias]: result }))
    } catch (cause) {
      setTestResults(prev => ({ ...prev, [alias]: { ok: false, error: errorMessage(cause) } }))
    } finally {
      setTestingAlias(null)
    }
  }

  const deleteHost = async (alias: string): Promise<void> => {
    if (!window.confirm(tt('hosts.deleteConfirm', { alias }))) return
    try {
      await api.deleteHost(alias)
      void load()
    } catch (cause) {
      setError(errorMessage(cause))
    }
  }

  const importConfig = async (legacy = false): Promise<void> => {
    if (legacy && !window.confirm(tt('hosts.importLegacyConfirm'))) return
    setNotice(null)
    setImporting(true)
    try {
      if (legacy) {
        const { added, skipped } = await api.importLegacyHosts()
        setNotice(!added && !skipped ? tt('hosts.legacyMissing') : tt('hosts.legacyImported', { added, skipped }))
      } else {
        const { parsed, added, skipped } = await api.importSshConfig()
        setNotice(tt('hosts.imported', { parsed, added, skipped }))
      }
      if (search.trim()) setSearch('')
      else void load()
    } catch (cause) {
      setError(legacy ? tt('hosts.legacyFailed') : errorMessage(cause))
    } finally {
      setImporting(false)
    }
  }

  return (
    <div className={css.fillBody}>
      <div className={css.toolbar}>
        <input className={css.search} type="search" placeholder={tt('hosts.search')} value={search} onChange={event => { setSearch(event.target.value) }} />
        <div className={css.toolbarSpacer} />
        <button type="button" className={css.primaryButton} onClick={() => { setDialog({ mode: 'create' }) }}>{tt('hosts.add')}</button>
        <button type="button" className={css.ghostButton} disabled={importing} onClick={() => { void importConfig() }}>{importing ? tt('common.loading') : tt('hosts.import')}</button>
        {desktop && <button type="button" className={css.ghostButton} disabled={importing} onClick={() => { void importConfig(true) }}>{tt('hosts.importLegacy')}</button>}
      </div>
      {notice !== null && <div className={css.banner} data-kind="ok">{notice}</div>}
      {error !== null && <div className={css.banner} data-kind="error">{tt('common.error', { error })}</div>}
      {hosts === null && error === null && <div className={css.loading}>{tt('common.loading')}</div>}
      {readFailed && <button type="button" className={css.ghostButton} onClick={() => { void load(search.trim() || undefined) }}>{tt('common.refresh')}</button>}
      {!readFailed && hosts !== null && hosts.length === 0 && <div className={css.empty}>{tt(search.trim() ? 'hosts.noMatch' : desktop ? 'hosts.desktopEmpty' : 'hosts.empty')}</div>}
      {!readFailed && hosts !== null && hosts.length > 0 && (
        <div className={css.tableWrap}>
          <table className={css.table}>
            <thead>
              <tr>
                <th>{tt('hosts.col.alias')}</th>
                <th>{tt('hosts.col.host')}</th>
                <th>{tt('hosts.col.user')}</th>
                <th>{tt('hosts.col.auth')}</th>
                <th>{tt('hosts.col.environment')}</th>
                <th>{tt('hosts.col.tags')}</th>
                <th>{tt('hosts.col.description')}</th>
                <th>{tt('hosts.col.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {hosts.map(host => {
                const test = testResults[host.alias]
                return (
                  <tr key={host.alias}>
                    <td className={css.mono}>{host.alias}</td>
                    <td className={css.mono}>{host.host}:{host.port}</td>
                    <td>{host.user}</td>
                    <td><span className={css.badge} data-kind={host.auth}>{host.auth === 'key' ? tt('form.auth.key') : tt('form.auth.password')}</span></td>
                    <td className={css.cellMuted}>{host.environment ?? ''}</td>
                    <td className={css.cellMuted}>{host.tags.join(', ')}</td>
                    <td className={css.cellMuted}>{host.description ?? ''}</td>
                    <td>
                      <div className={css.actions}>
                        <button type="button" className={css.linkButton} disabled={testingAlias === host.alias} onClick={() => { void runTest(host.alias) }}>
                          {testingAlias === host.alias ? tt('hosts.testing') : tt('hosts.test')}
                        </button>
                        {testingAlias === host.alias && <span className={css.spinner} aria-hidden="true" />}
                        {test !== undefined && (
                          <span className={css.inlineTest} data-status={test.ok ? 'ok' : 'fail'}>
                            {test.hostKey ? tt(`hosts.key.${test.hostKey.reason}`, { endpoint: test.hostKey.endpoint, fingerprint: test.hostKey.fingerprint })
                              : test.ok ? tt('hosts.testOk', { latency: test.latencyMs ?? 0 }) : tt('hosts.testFail', { error: test.error ?? '' })}
                          </span>
                        )}
                        {test?.hostKey?.reason === 'unknown' && (
                          <button type="button" className={css.linkButton} disabled={testingAlias === host.alias}
                            onClick={() => { void runTest(host.alias, test.hostKey) }}>{tt('hosts.key.confirm')}</button>
                        )}
                        <button type="button" className={css.linkButton} onClick={() => { setDialog({ mode: 'edit', host }) }}>{tt('hosts.edit')}</button>
                        <button type="button" className={css.linkButton} data-danger onClick={() => { void deleteHost(host.alias) }}>{tt('hosts.delete')}</button>
                        <button type="button" className={css.ghostButton} onClick={() => { onConnect(host.alias) }}>{tt('hosts.connected')}</button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {dialog !== null && (
        <HostFormDialog
          api={api}
          editing={dialog.mode === 'edit' ? dialog.host : null}
          onClose={() => { setDialog(null) }}
          onSaved={() => { setDialog(null); void load() }}
        />
      )}
    </div>
  )
}
