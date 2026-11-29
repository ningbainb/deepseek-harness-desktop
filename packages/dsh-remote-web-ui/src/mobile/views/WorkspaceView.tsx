/**
 * Landing level: the workspace roster. The mobile surface opens straight
 * here — no new-session homepage — and every workspace row is a thin
 * fetch from workspace.list (the roster is small; sessions are not loaded
 * until a workspace is opened).
 */

import { useEffect, useState } from 'react'
import type { WorkspaceView as WorkspaceRow } from '../../mobile-contract.ts'
import { listWorkspaces } from '../api.ts'
import { errorText } from './presentation.ts'
import { activityCopy } from '../activity-copy.ts'
import { mobileCopy } from '../copy.ts'
import { ThemeToggle } from '../theme-toggle.tsx'

/** Props for the workspace roster. */
export interface WorkspaceViewProps {
  /** Workspace carried by the pairing link; opened after the roster loads. */
  openActivity?: () => void
  initialWorkspaceId?: string
  /** Open one workspace's session list. */
  onPick(workspace: WorkspaceRow): void
}

/**
 * Render the workspace roster.
 * @param props - the pick action.
 * @returns the roster.
 */
export function WorkspaceView({ initialWorkspaceId, onPick, openActivity }: WorkspaceViewProps) {
  const t = mobileCopy()
  const [items, setItems] = useState<WorkspaceRow[] | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)

  useEffect(() => {
    let cancelled = false
    void listWorkspaces().then(
      (rows) => {
        if (cancelled) return
        const target = initialWorkspaceId === undefined
          ? undefined
          : rows.find(workspace => workspace.workspaceId === initialWorkspaceId)
        if (target !== undefined) {
          onPick(target)
          return
        }
        setItems(rows)
      },
      (reason: unknown) => {
        if (cancelled) return
        setError(errorText(reason))
      },
    )
    return () => { cancelled = true }
  }, [initialWorkspaceId, onPick])

  if (error !== undefined) {
    return (
      <div className="mobile">
        <header className="mobile-header">
          <h1 className="mobile-title">{t.workspaces}</h1>
          <ThemeToggle />
        </header>
        <div className="mobile-empty">
          <p className="mobile-error">{t.loadError}{error}</p>
          <button type="button" className="mobile-button" onClick={() => { setError(undefined); setItems(undefined) }}>
            {t.retry}
          </button>
        </div>
      </div>
    )
  }

  if (items === undefined) {
    return (
      <div className="mobile">
        <header className="mobile-header">
          <h1 className="mobile-title">{t.workspaces}</h1>
          <ThemeToggle />
        </header>
        <div className="mobile-empty">
          <p className="mobile-muted">{t.loading}</p>
        </div>
      </div>
    )
  }

  if (items.length === 0) {
    return (
      <div className="mobile">
        <header className="mobile-header">
          <h1 className="mobile-title">{t.workspaces}</h1>
          <ThemeToggle />
        </header>
        <div className="mobile-empty">
          <p className="mobile-muted">{t.noWorkspaces}</p>
          <button className="mobile-button" type="button" onClick={openActivity}>{activityCopy().title}</button>
        </div>
      </div>
    )
  }

  return (
    <div className="mobile">
      <header className="mobile-header">
        <h1 className="mobile-title">{t.workspaces}</h1>
        <ThemeToggle />
      </header>
      <button className="mobile-button" type="button" onClick={openActivity}>{activityCopy().title}</button>
      <ul className="mobile-list">
        {items.map(workspace => (
          <li key={workspace.workspaceId}>
            <button type="button" className="mobile-row" onClick={() => { onPick(workspace) }}>
              <span className="mobile-rowTitle">{workspace.title}</span>
              <span className="mobile-rowMeta">{workspace.path}</span>
              <span className="mobile-chevron">›</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
