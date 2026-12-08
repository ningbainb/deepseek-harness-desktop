import { useEffect, useState } from 'react'
import css from './memory.module.css'

export interface TurnReuseMemoryItem {
  id: string
  scope: string
  preview: string
  updatedAt: number
  reason?: string
}

export interface TurnReuseEvidenceRecord {
  turn: number
  memories: readonly TurnReuseMemoryItem[]
  skills: readonly string[]
  recordedAt: number
}

interface TurnTailProps {
  sessionId?: string
  turn?: { turn?: number; status?: string; endedAt?: number; finished?: boolean }
  t?: (key: string, params?: Record<string, string | number>) => string
}

const evidenceCache = new Map<string, { at: number; turns: Record<string, TurnReuseEvidenceRecord> }>()
const CACHE_TTL_MS = 4_000

async function loadTurnEvidence(sessionId: string, signal: AbortSignal, bypassCache = false): Promise<Record<string, TurnReuseEvidenceRecord>> {
  const cached = evidenceCache.get(sessionId)
  if (!bypassCache && cached && Object.keys(cached.turns).length > 0 && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.turns
  }
  const response = await fetch(`/api/dsh-memory/turn-evidence?sessionId=${encodeURIComponent(sessionId)}`, {
    signal,
    cache: 'no-store',
  })
  if (!response.ok) return {}
  const data = await response.json() as { ok?: boolean; turns?: Record<string, TurnReuseEvidenceRecord> }
  const turns = data?.ok && data.turns && typeof data.turns === 'object' ? data.turns : {}
  if (Object.keys(turns).length > 0) {
    evidenceCache.set(sessionId, { at: Date.now(), turns })
    while (evidenceCache.size > 32) {
      const oldest = evidenceCache.keys().next().value
      if (oldest !== undefined) evidenceCache.delete(oldest)
    }
  }
  return turns
}

function isZhDocument(): boolean {
  return typeof document === 'undefined' || !document.documentElement.lang.toLowerCase().startsWith('en')
}

function scopeLabel(scope: string, zh: boolean): string {
  if (scope === 'global') return zh ? '全局' : 'Global'
  if (scope === 'workspace') return zh ? '工作区' : 'Workspace'
  return zh ? '当前会话' : 'Session'
}

/**
 * Renders a whisper-quiet, verifiable reuse evidence pill below assistant turns
 * that actually applied saved local memories or invoked skills. Renders nothing
 * when no memory or skill was reused.
 */
export function TurnReuseEvidence({ sessionId, turn }: TurnTailProps) {
  const turnNumber = typeof turn?.turn === 'number' ? turn.turn : undefined
  const isSettled = turn?.finished === true
    || turn?.endedAt !== undefined
    || turn?.status === 'done'
    || turn?.status === 'idle'
    || turn?.status === 'completed'
  const turnPhase = `${turn?.status ?? ''}:${turn?.endedAt ?? ''}:${String(turn?.finished ?? '')}`
  const [record, setRecord] = useState<TurnReuseEvidenceRecord | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!sessionId || turnNumber === undefined) {
      setRecord(null)
      return
    }
    const controller = new AbortController()
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const read = async (bypassCache: boolean, allowRetry: boolean) => {
      try {
        const turns = await loadTurnEvidence(sessionId, controller.signal, bypassCache)
        if (controller.signal.aborted) return
        const hit = turns[String(turnNumber)]
        if (hit && (hit.memories.length > 0 || hit.skills.length > 0)) {
          setRecord(hit)
          return
        }
        setRecord(null)
        if (allowRetry) {
          retryTimer = setTimeout(() => { void read(true, false) }, 1_800)
        }
      } catch {
        if (!controller.signal.aborted) setRecord(null)
      }
    }
    void read(isSettled, true)
    return () => {
      controller.abort()
      if (retryTimer !== undefined) clearTimeout(retryTimer)
    }
  }, [sessionId, turnNumber, turnPhase, isSettled])

  if (!record) return null
  const zh = isZhDocument()
  const parts: string[] = []
  if (record.memories.length > 0) {
    parts.push(zh ? `参考了 ${record.memories.length} 条本机记忆` : `Used ${record.memories.length} local ${record.memories.length === 1 ? 'memory' : 'memories'}`)
  }
  if (record.skills.length > 0) {
    const names = record.skills.map(name => `/${name}`).join('、')
    parts.push(record.memories.length > 0
      ? (zh ? `技能 ${names}` : `skill ${names}`)
      : (zh ? `使用了技能 ${names}` : `Used skill ${names}`))
  }

  return (
    <div className={css.reuseEvidence} data-dsh-turn-reuse={turnNumber}>
      <button
        type="button"
        className={css.reuseChip}
        aria-expanded={open}
        onClick={() => { setOpen(value => !value) }}
      >
        <svg className={css.reuseIcon} width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4.5 2.5h7a1 1 0 0 1 1 1v10l-4.5-2.7-4.5 2.7v-10a1 1 0 0 1 1-1Z" />
        </svg>
        <span>{parts.join(' · ')}</span>
        <svg className={css.reuseChevron} data-open={open || undefined} width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 4.5 6 7.5 9 4.5" />
        </svg>
      </button>
      {open && (
        <div className={css.reuseDetail} role="region" aria-label={zh ? '复用证据明细' : 'Verifiable reuse evidence'}>
          {record.skills.length > 0 && (
            <div className={css.reuseGroup}>
              <span className={css.reuseGroupLabel}>{zh ? '本次用到的技能' : 'Applied skills'}</span>
              <div className={css.reusePillRow}>
                {record.skills.map(skill => (
                  <code key={skill} className={css.reuseSkillTag}>/{skill}</code>
                ))}
              </div>
            </div>
          )}
          {record.memories.length > 0 && (
            <div className={css.reuseGroup}>
              <span className={css.reuseGroupLabel}>{zh ? '本次参考的本机记忆' : 'Applied local memories'}</span>
              <ul className={css.reuseMemoryList}>
                {record.memories.map(item => (
                  <li key={`${item.id}-${item.updatedAt}`} className={css.reuseMemoryItem}>
                    <span className={css.reuseScopeBadge}>{scopeLabel(item.scope, zh)}</span>
                    <span className={css.reuseMemoryText}>{item.preview}</span>
                    <time className={css.reuseMemoryTime} dateTime={new Date(item.updatedAt).toISOString()}>
                      {new Date(item.updatedAt).toLocaleDateString()}
                    </time>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
