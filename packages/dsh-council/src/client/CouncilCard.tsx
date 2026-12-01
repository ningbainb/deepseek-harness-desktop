import type { CouncilDockProps } from './sdk-adapter.ts'
import { decodeCouncilResult } from '../core/protocol.ts'
import type { CouncilOutcome } from './council-history.ts'
import styles from './council.module.css'

export function CouncilCard({ outcome, t }: { outcome: CouncilOutcome | null; t: CouncilDockProps['t'] }) {
  const result = decodeCouncilResult(outcome?.text)
  if (!result) return (
    <div className={styles.card} data-dsh-council-state={outcome ? 'unavailable' : 'pending'} role="status">
      <strong>{t('title')}</strong>
      <p>{outcome ? t('failed') : t('pending')}</p>
      {outcome?.kind === 'error' && outcome.text && <p>{outcome.text}</p>}
    </div>
  )

  const list = (key: 'consensus' | 'differences', lines: string[]) => lines.length > 0 && (
    <section aria-label={t(key)}><h4>{t(key)}</h4>
      <ul>{lines.map((line, index) => <li key={index}>{line}</li>)}</ul>
    </section>
  )
  return (
    <article className={styles.card} data-dsh-council-mode={result.mode} aria-label={t('title')}>
      <header><strong>{t('title')}</strong><span>{t(result.mode)}</span></header>
      <section aria-label={t('conclusion')}>
        <h4>{t('conclusion')}</h4><p>{result.conclusion}</p>
      </section>
      {list('consensus', result.consensus)}
      {list('differences', result.differences)}
      {(result.singleModel || result.unavailable > 0 || !result.synthesized) && <div className={styles.notice}>
        {result.singleModel && <p>{t('single')}</p>}
        {result.unavailable > 0 && <p>{t('partial')}</p>}
        {!result.synthesized && <p>{t('fallback')}</p>}
      </div>}
      <details data-dsh-council-proposals>
        <summary>{t('proposals')}</summary>
        {result.proposals.map(proposal => <section key={proposal.id}>
          <h4>{proposal.role === 'member' ? t('proposal', { id: proposal.id }) : t(proposal.role)}</h4>
          <p>{proposal.text}</p>
        </section>)}
      </details>
      {result.reviews.length > 0 && <details>
        <summary>{t(result.mode === 'debate' ? 'rebuttals' : 'reviews')}</summary>
        {result.reviews.map(review => <section key={review.from}>
          <h4>{t('proposal', { id: review.from })}</h4>
          {review.ranking.length > 0 && <p>{t('ranking')} {review.ranking.join(' > ')}</p>}
          <p>{review.text}</p>
        </section>)}
      </details>}
    </article>
  )
}
