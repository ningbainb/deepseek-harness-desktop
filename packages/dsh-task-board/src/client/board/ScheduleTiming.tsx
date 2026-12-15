import { useEffect, useState } from 'react'
import { t, taskBoardLanguage } from '../locales.ts'
import styles from './ScheduleTiming.module.css'
import { useTaskEdit } from './WhaleTask.tsx'

const weekdays = {
  zh: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'],
  en: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
}

// Accept only literal wall-clock times. A step or calendar constraint must
// stay in the full editor even when it happens to match a single instant.
function simpleTiming(cron: string) {
  const parts = cron.trim().split(/\s+/)
  const [minute, hour, date, month, weekday] = parts
  if (parts.length !== 5 || date !== '*' || month !== '*' ||
    !/^[0-5]?\d$/.test(minute) || !/^(?:[01]?\d|2[0-3])$/.test(hour)) return
  let repeat: string
  if (['*', '0-6', '1-7', '0-7', '0,1,2,3,4,5,6', '1,2,3,4,5,6,7'].includes(weekday)) repeat = '*'
  else if (weekday === '1-5' || weekday === '1,2,3,4,5') repeat = '1-5'
  else if (/^[0-7]$/.test(weekday)) repeat = weekday === '7' ? '0' : weekday
  else return
  return { minute, hour, weekday, repeat, time: hour.padStart(2, '0') + ':' + minute.padStart(2, '0') }
}

/** Edits only the clock and weekday. Enabling a schedule stays with its owner. */
export function ScheduleTiming({ cron, onChange }: { cron: string; onChange(cron: string): void }) {
  const timing = simpleTiming(cron)
  const [draft, setDraft] = useState<string>()
  useEffect(() => setDraft(undefined), [cron])
  useTaskEdit(draft !== undefined && draft !== timing?.time)
  if (!timing) return null
  const { time, minute, hour, weekday, repeat } = timing
  const language = taskBoardLanguage()
  const commit = (value: string) => {
    setDraft(undefined)
    if (value === time || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return
    const [h, m] = value.split(':')
    onChange(`${Number(m)} ${Number(h)} * * ${weekday}`)
  }
  return <div className={styles.timing} data-dsh-schedule-timing="">
    <select aria-label={language === 'zh' ? '重复频率' : 'Repeat'} value={repeat}
      onChange={event => {
        const next = event.currentTarget.value
        if (next && next !== repeat) onChange(`${minute} ${hour} * * ${next}`)
      }}>
      <option value="*">{t('work.daily')}</option>
      <option value="1-5">{t('work.weekdays')}</option>
      {weekdays[language].map((day, index) => <option key={day} value={(index + 1) % 7}>
        {t('work.weekly', { day })}
      </option>)}
    </select>
    <input type="time" step={60} aria-label={language === 'zh' ? '执行时间' : 'Run time'}
      value={draft ?? time}
      onChange={event => setDraft(event.currentTarget.value)}
      onBlur={event => commit(event.currentTarget.value)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
        event.preventDefault()
        event.stopPropagation()
        if (event.key === 'Enter') commit(event.currentTarget.value)
        else setDraft(undefined)
      }} />
  </div>
}
