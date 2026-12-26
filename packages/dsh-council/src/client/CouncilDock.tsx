import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { CouncilCard } from './CouncilCard.tsx'
import { councilHistoryReader, type CouncilEventSource } from './council-history.ts'
import type { CouncilDockProps } from './sdk-adapter.ts'
import styles from './council.module.css'

export function CouncilDock({ source, t }: CouncilDockProps & { source: CouncilEventSource | undefined }) {
  return source ? <SessionCouncilDock source={source} t={t} /> : null
}

function SessionCouncilDock({ source, t }: Pick<CouncilDockProps, 't'> & { source: CouncilEventSource }) {
  const subscribe = useCallback((notify: () => void) => source.subscribe(notify), [source])
  const read = useMemo(() => councilHistoryReader(source), [source])
  const [latest, ...earlier] = useSyncExternalStore(subscribe, read)
  if (!latest) return null
  return <div data-dsh-council-dock>
    <CouncilCard key={latest.id} outcome={latest.outcome} t={t} />
    {earlier.length > 0 && <details className={styles.history}>
      <summary>{t('history')}</summary>
      {earlier.map(row => <CouncilCard key={row.id} outcome={row.outcome} t={t} />)}
    </details>}
  </div>
}
