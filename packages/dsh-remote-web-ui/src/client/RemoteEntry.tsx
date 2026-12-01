/**
 * The sidebar remote-control seat: the update trigger plus the phone-icon
 * trigger beside the settings button, and the pairing panel modal. Owns the
 * panel behavior — token minting on open, the status SSE subscription,
 * stop/refresh/copy — and renders the pure {@link RemotePanel} body. The
 * update seat (the dsh-web-ui self-update flow) rides the same footer row,
 * rendered by {@link UpdateEntry}. Component-local state per the client
 * stack rules: nothing here survives remounts or crosses entries.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ISessions, SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { IWorkspaces } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { PairingPhase } from '../pairing.ts'
import { createDesktopClient, type DesktopAvailability, type LocalLanGatewayStatus } from '@ningbainb/dsh-desktop-client'
import { RemotePanel, type PanelState } from './RemotePanel.tsx'
import { copyText, issuePair, stopPair, type IssueResponse, type PairStateFrame, type TunnelStatusFrame } from './pair-api.ts'
import { PhoneIcon } from './PhoneIcon.tsx'
import { UpdateEntry } from './UpdateEntry.tsx'
import css from './remote.module.css'

const desktopClient = createDesktopClient()

/** Entry props: the sidebar column state + the standard locale seat. */
export interface RemoteEntryServices {
  sessions?: ISessions
  workspaces?: IWorkspaces
  /** Compatibility input for callers mounted against the pre-1.1.5 slot kit. */
  useWorkspaces?: (selector: (state: { recentWorkspaceId?: string }) => unknown) => unknown
}

export type RemoteEntryProps = PropsRuntime<'sidebar.remote'> & PropsLocale<'remote'> & RemoteEntryServices

/** Apply one status frame onto the current ready state. */
function mergeFrame(state: PanelState, frame: PairStateFrame): PanelState {
  if (state.kind !== 'ready') return state
  return {
    ...state,
    phase: frame.phase,
    deviceCount: frame.deviceCount,
    onlineCount: frame.onlineCount,
    ...(frame.tunnel !== undefined ? { tunnel: frame.tunnel as TunnelStatusFrame } : {}),
  }
}

/**
 * Render the remote-control trigger and panel.
 * @param props - composed slot props (contract in this package).
 * @returns the entry element tree.
 */
const EMPTY_SESSION_LIST = {
  ids: [],
  byId: {},
  phase: 'ready',
  subagentsByParent: {},
  jobsBySession: {},
} as const
const EMPTY_WORKSPACE_LIST = {
  items: [],
  archivedSessionIds: [],
  state: 'idle',
  phase: 'ready',
  error: null,
} as const
const EMPTY_SESSION_SOURCE = {
  subscribe: () => () => {},
  getSnapshot: () => EMPTY_SESSION_LIST,
}

function mainViewSessionId(byId: SessionListState['byId']) {
  return Object.values(byId).find(row => Object.entries(row.retainedBy)
    .some(([source, count]) => source === 'mainView' && count > 0))?.id
}
const EMPTY_WORKSPACE_SOURCE = {
  subscribe: () => () => {},
  getSnapshot: () => EMPTY_WORKSPACE_LIST,
}

export function RemoteEntry({ wide, sessions, workspaces, useWorkspaces, t }: RemoteEntryProps) {
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<PanelState>({ kind: 'lan-required' })
  const [copied, setCopied] = useState(false)
  const [lanGateway, setLanGateway] = useState<LocalLanGatewayStatus | DesktopAvailability | undefined>(undefined)
  const [lanGatewayBusy, setLanGatewayBusy] = useState(false)
  const [selectedLanAddress, setSelectedLanAddress] = useState<string | undefined>(undefined)
  const eventSource = useRef<EventSource | undefined>(undefined)
  const opening = useRef(0)

  // The current workspace (the recent-workspace projection the shell's New
  // Session flow targets) — the deep-link target for the phone.
  const sessionSource = sessions?.list ?? EMPTY_SESSION_SOURCE
  const workspaceSource = workspaces?.list ?? EMPTY_WORKSPACE_SOURCE
  const sessionList = useSyncExternalStore(
    listener => sessionSource.subscribe(listener),
    () => sessionSource.getSnapshot(),
    () => sessionSource.getSnapshot(),
  )
  const workspaceList = useSyncExternalStore(
    listener => workspaceSource.subscribe(listener),
    () => workspaceSource.getSnapshot(),
    () => workspaceSource.getSnapshot(),
  )
  const legacyWorkspaceId = useWorkspaces?.(state => (state as { recentWorkspaceId?: string }).recentWorkspaceId) as string | undefined
  const currentSessionId = mainViewSessionId(sessionList.byId)
  const currentWorkspaceId = currentSessionId === undefined
    ? undefined
    : workspaceList.items.find(workspace => workspace.sessionIds.includes(currentSessionId))?.workspaceId
  const workspaceId = currentWorkspaceId ?? workspaceList.items[0]?.workspaceId ?? legacyWorkspaceId

  const closeEventSource = useCallback(() => {
    opening.current++
    eventSource.current?.close()
    eventSource.current = undefined
  }, [])

  const mint = useCallback(async (address?: string): Promise<PanelState> => {
    let result: IssueResponse
    try {
      result = await issuePair(workspaceId, address)
    } catch {
      // Fetch/network failure: show an explicit state instead of silently
      // leaving the panel on its initial banner.
      return { kind: 'unreachable' }
    }
    if (!result.ok) {
      // 403 is the loopback-only fence refusing a LAN origin (the panel is a
      // desktop control endpoint); 409 means the server never bound 0.0.0.0;
      // 400 means the requested LAN literal is no longer constructible.
      if (result.code === 'forbidden') return { kind: 'loopback-required' }
      if (result.code === 'unknown-address') return { kind: 'unreachable' }
      return { kind: 'lan-required' }
    }
    const publicBaseUrl = result.publicBaseUrl
    return {
      kind: 'ready',
      url: result.url,
      expiresAt: result.expiresAt,
      expired: Date.now() > result.expiresAt,
      phase: 'waiting',
      deviceCount: 0,
      onlineCount: 0,
      // Whether this QR is built on the configured public (tunneled) base.
      public: publicBaseUrl !== undefined && result.url.startsWith(publicBaseUrl),
      ...(publicBaseUrl !== undefined ? { publicBaseUrl } : {}),
      // The issued URL names the requested (or default first) literal; the
      // public link has no LAN literal, so no radio row is selected then.
      address: address ?? result.lanAddresses[0] ?? '',
      lanAddresses: result.lanAddresses,
    }
  }, [workspaceId])

  const openPanel = useCallback(async (): Promise<void> => {
    const attempt = ++opening.current
    setOpen(true)
    const [next, gateway] = await Promise.all([mint(), desktopClient.getLocalLanGatewayStatus()])
    if (attempt !== opening.current) return
    setLanGateway(gateway)
    if (!('available' in gateway)) setSelectedLanAddress(gateway.address ?? gateway.availableAddresses[0])
    setState(next)
    // Live status: the desktop panel mirrors the pairing service state. The
    // stream only makes sense in the ready state — on a failure banner the
    // events endpoint is unreachable too (loopback fence), so opening it
    // would just start a doomed reconnect loop.
    if (next.kind !== 'ready') return
    const source = new EventSource('/api/pair/events')
    eventSource.current = source
    source.onmessage = (event) => {
      try {
        const frame = JSON.parse(event.data as string) as PairStateFrame
        if (frame.type !== 'state') return
        setState(previous => mergeFrame(previous, frame))
      } catch {
        // Malformed frames are dropped; the snapshot on open is authoritative.
      }
    }
  }, [mint])

  const closePanel = useCallback(() => {
    closeEventSource()
    setOpen(false)
  }, [closeEventSource])

  // Expiry flip: one timeout per token lifetime (reset by refresh).
  useEffect(() => {
    if (state.kind !== 'ready') return
    if (state.expired) return
    const delay = state.expiresAt - Date.now()
    if (delay <= 0) {
      setState(previous => previous.kind === 'ready' ? { ...previous, expired: true } : previous)
      return
    }
    const timer = window.setTimeout(() => {
      setState(previous => previous.kind === 'ready' ? { ...previous, expired: true } : previous)
    }, delay)
    return () => { window.clearTimeout(timer) }
  }, [state])

  // Unmount safety: never leave the stream open.
  useEffect(() => closeEventSource, [closeEventSource])

  useEffect(() => desktopClient.subscribeLocalLanGatewayStatus((status) => {
    setLanGateway(status)
    setSelectedLanAddress(current => current ?? status.address ?? status.availableAddresses[0])
  }), [])

  const handleStop = useCallback(() => {
    // A failed stop request is harmless: the optimistic phase flip below
    // keeps the UI honest, and the status stream confirms the stopped phase.
    void stopPair().catch(() => {})
    // Optimistic fallback; the status stream confirms with the stopped phase.
    setState(previous => previous.kind === 'ready' ? { ...previous, phase: 'stopped' as PairingPhase } : previous)
  }, [])

  const handleRefresh = useCallback(() => {
    void mint().then(setState)
  }, [mint])

  /** Re-mint against another LAN literal (multi-homed machines). */
  const handlePickAddress = useCallback((address: string) => {
    void mint(address).then(setState)
  }, [mint])

  /** Re-mint against the configured public (tunneled) base. */
  const handlePickPublic = useCallback(() => {
    void mint().then(setState)
  }, [mint])

  const handleCopy = useCallback(() => {
    if (state.kind !== 'ready') return
    void copyText(state.url).then((ok) => {
      if (!ok) return
      setCopied(true)
      window.setTimeout(() => { setCopied(false) }, 1500)
    })
  }, [state])

  const handleEnableLan = useCallback(() => {
    if (lanGateway === undefined || 'available' in lanGateway || selectedLanAddress === undefined) return
    setLanGatewayBusy(true)
    void desktopClient.configureLocalLanGateway({
      enabled: true,
      address: selectedLanAddress,
      port: lanGateway.port,
    }).then(setLanGateway).finally(() => { setLanGatewayBusy(false) })
  }, [lanGateway, selectedLanAddress])

  const handleDisableLan = useCallback(() => {
    if (lanGateway === undefined || 'available' in lanGateway) return
    setLanGatewayBusy(true)
    void desktopClient.configureLocalLanGateway({ enabled: false, port: lanGateway.port })
      .then((status) => {
        setLanGateway(status)
        closePanel()
      })
      .finally(() => { setLanGatewayBusy(false) })
  }, [closePanel, lanGateway])

  return (
    <>
      <div className={css.entryRow} data-rail={wide ? undefined : 'rail'}>
        <UpdateEntry wide={wide} t={t} />
        <TooltipAnchor wide={wide} label={t('entry.label')} open={open} onClick={openPanel} />
      </div>
      {open && createPortal((
        <div className={css.overlay} role="presentation">
          <div className={css.mask} aria-hidden="true" onClick={closePanel} />
          <RemotePanel
            t={t}
            state={state}
            copied={copied}
            onClose={closePanel}
            onStop={handleStop}
            onRefresh={handleRefresh}
            onCopy={handleCopy}
            onPickAddress={handlePickAddress}
            onPickPublic={handlePickPublic}
            lanGateway={lanGateway}
            lanGatewayBusy={lanGatewayBusy}
            selectedLanAddress={selectedLanAddress}
            onSelectLanAddress={setSelectedLanAddress}
            onEnableLan={handleEnableLan}
            onDisableLan={handleDisableLan}
          />
        </div>
      ), document.body)}
    </>
  )
}

/** The trigger: an icon button matching the settings rail/row geometry. */
function TooltipAnchor({ wide, label, open, onClick }: { wide: boolean; label: string; open: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className={css.trigger}
      data-wide={wide ? undefined : 'rail'}
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={open}
      title={label}
      onClick={onClick}
    >
      <PhoneIcon size={wide ? 16 : 18} />
    </button>
  )
}
