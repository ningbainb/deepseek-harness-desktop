import { useEffect, useState } from 'react'
import { artUrl, OUTFITS, outfitName, UNLOCKS, type IslandRecord, type Outfit, type View, type IslandTranslator } from './model.ts'
import { specimens } from './work-state.ts'
import { IslandIcon } from './IslandIcon.tsx'
import css from './Guide.module.css'

interface GuideProps {
  record: IslandRecord
  t: IslandTranslator
  open: (view: View) => void
  wear: (id: Outfit) => void
  skill: (species: number) => void
}

export function Guide({ record, t, open, wear, skill }: GuideProps) {
  const [closet, setCloset] = useState(false)
  const [index, setIndex] = useState(() => Math.max(0, specimens.findIndex((_, i) => record.counts[i] > 0)))
  const [outfit, setOutfit] = useState(record.outfit)
  useEffect(() => setOutfit(record.outfit), [record.outfit])
  const book = t('island.book')
  const wardrobe = t('island.wardrobe')
  const stars = (n: number) => t('island.stars', { n })
  const worn = t('island.equipped')
  const discovered = specimens.filter((_, i) => record.counts[i] > 0).length
  const unlocked = OUTFITS.filter(id => UNLOCKS[id] <= record.score).length
  const missing = UNLOCKS[outfit] - record.score
  const wearing = record.outfit === outfit
  const id = specimens[index]
  const name = t(`island.${id}.name`), place = t(`island.${id}.region`)
  const hint = t(`island.${id}.habitat`), story = t(`island.${id}.story`)
  const found = record.counts[index] > 0
  const play = () => open('game')
  const items = closet ? OUTFITS.map(id => ({
    id, title: outfitName(id, t), image: artUrl(`${id}.png`), selected: id === outfit, pick: () => setOutfit(id),
    status: id === record.outfit ? worn : record.score < UNLOCKS[id] ? stars(UNLOCKS[id]) : t('island.unlocked'),
    locked: record.score < UNLOCKS[id],
  })) : specimens.map((entry, i) => ({
    id: i, title: t(`island.${entry}.name`), image: artUrl(`guide-${i}.svg`), selected: index === i, pick: () => setIndex(i),
    status: record.counts[i] ? t('island.catches', { n: record.counts[i] }) : t('island.undiscovered'),
    locked: !record.counts[i],
  }))

  return <section className={css.guide} aria-label={t('island.guide')} data-dsh-island-guide="">
    <div className={css.inner}>
      <header className={css.header}>
        <div className={css.switcher} role="group" aria-label={t('island.collection')}>
          <button type="button" aria-label={book} aria-pressed={!closet} onClick={() => setCloset(false)}>
            <IslandIcon name="book" />{book}<span>{discovered}/{specimens.length}</span>
          </button>
          <button type="button" aria-label={wardrobe} aria-pressed={closet} onClick={() => setCloset(true)}>
            <IslandIcon name="shirt" />{wardrobe}<span>{unlocked}/{OUTFITS.length}</span>
          </button>
        </div>
        <span className={css.stars}><IslandIcon name="star" />{stars(record.score)}</span>
      </header>
      <div className={css.content}>
        <div className={css.items} role="group" aria-label={closet ? wardrobe : book}>
          {items.map(item => <button key={item.id} type="button" aria-pressed={item.selected} onClick={item.pick}
            data-island-item={item.id} data-undiscovered={!closet && item.locked}>
            <img alt="" draggable={false} src={item.image} />
            <strong>{item.title}</strong>
            <span>{closet && item.locked && <IslandIcon name="lock" size={13} />}
              {item.id === record.outfit && <IslandIcon name="check" size={14} />}{item.status}</span>
          </button>)}
        </div>
        <article className={css.details}>
          <img alt="" draggable={false} className={css.preview} data-undiscovered={!closet && !found}
            src={artUrl(closet ? `${outfit}.png` : `guide-${index}.svg`)} />
          <div className={css.copy} role="status" aria-atomic="true">
            <h3>{closet ? outfitName(outfit, t) : name}</h3>
            {closet ? <p>{missing > 0
              ? t('island.unlock', { n: missing })
              : wearing ? t('island.currentOutfit')
                : t('island.wearHelp')}</p>
            : <><p>{place} · {hint}</p>{found && <p>{story}</p>}</>}
          </div>
          <div className={css.operations}>
            {!closet && <button type="button" className={css.prompt} data-island-skill={index}
              aria-haspopup="dialog" title={t('island.work.preview')} onClick={() => skill(index)}>
              <IslandIcon name="link"/>{t(`island.work.${id}`)}
            </button>}
            {closet && missing <= 0 ? <button className={css.action} type="button" aria-disabled={wearing}
              onClick={() => { if (!wearing) wear(outfit) }}>
              <IslandIcon name={wearing ? 'check' : 'shirt'} />{wearing ? worn : t('island.wear')}
            </button> : <button className={css.action} type="button" onClick={play}>
              <IslandIcon name="game" />{t('island.catch')}
            </button>}
          </div>
        </article>
      </div>
    </div>
  </section>
}
