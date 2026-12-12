import type { JournalEntry, TaskRecord } from './tasks.ts'
import { isValidCron } from './schedule.ts'

export function taskWorkspace(task: TaskRecord): string | undefined {
  const latest = task.executions.at(-1)
  const launching = task.status === 'running' && !latest?.sessionId && !latest?.workspaceId
  const id = task.pinnedWorkspace ?? (launching ? task.executions.at(-2) : latest)?.workspaceId
  return !id || id === 'legacy' || id === 'shared' ? undefined : id
}

const fold = (value: string) => value.normalize('NFKC').toLowerCase()
export const JOURNAL_PREVIEW_SIZE = 4

/** Search the visible tasks' current notes only. The result holds references,
 * never a separate index that could outlive a deletion or workspace switch. */
export function searchJournal(tasks: readonly TaskRecord[], query: string) {
  return searchJournalPage(tasks, query, false).matches
}

export function searchJournalPage(tasks: readonly TaskRecord[], query: string, preview: boolean) {
  const words = [...new Set(fold(query).trim().split(/\s+/u).filter(Boolean))]
  const matches: { task: TaskRecord; note: JournalEntry }[] = []
  let total = 0
  if (!words.length) return { matches, total }
  for (const task of tasks) {
    if (!task.journal?.length || task.personalRoutineOwner !== undefined) continue
    const scope = taskWorkspace(task)
    // A single word must hit the note itself. For longer queries, check
    // each title once and require only the missing words from each note.
    const title = words.length > 1 ? fold(task.title) : ''
    const required = words.length > 1 ? words.filter(word => !title.includes(word)) : words
    for (const note of task.journal) {
      if (note.workspaceId !== scope) continue
      const text = fold(note.text)
      const hit = required.length ? required.every(word => text.includes(word)) : words.some(word => text.includes(word))
      if (!hit) continue
      total++
      if (!preview) {
        matches.push({ task, note })
        continue
      }
      // While typing keep only the first four, preserving input order on ties.
      let index = matches.length
      while (index > 0 && matches[index - 1].note.at < note.at) index--
      if (index === JOURNAL_PREVIEW_SIZE) continue
      if (matches.length === JOURNAL_PREVIEW_SIZE) matches.pop()
      matches.splice(index, 0, { task, note })
    }
  }
  if (!preview) matches.sort((a, b) => b.note.at - a.note.at)
  return { matches, total }
}

function terms(input: string) {
  const tokens = new Set<string>()
  // Mixed project names such as Q4预算 should match both Q4 and 预算.
  for (const match of fold(input.slice(0, 1200)).matchAll(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}_-])+/gu)) {
    const word = match[0]
    if (/^\p{Script=Han}/u.test(word)) {
      let previous = ''
      for (const character of word) {
        if (previous) tokens.add(previous + character)
        previous = character
      }
    } else if (word.length > 1 && /[\p{L}\p{N}]/u.test(word)) tokens.add(word)
  }
  return tokens
}

/** Fuse recency and lexical rank on a bounded local set, preserving context provenance. */
export function selectContext(task: TaskRecord, tasks: readonly TaskRecord[], budget = 1600) {
  const workspace = taskWorkspace(task)
  const query = terms(task.title + ' ' + task.description + ' ' + task.prompt)
  const candidates = tasks.filter(row => row.personalRoutineOwner === undefined && row.journal?.length
    && (row.id === task.id || (workspace && taskWorkspace(row) === workspace)))
    .sort((a, b) => Number(b.id === task.id) - Number(a.id === task.id) || b.updatedAt - a.updatedAt).slice(0, 50)
    .flatMap(row => (row.journal ?? []).filter(note => note.workspaceId === workspace && (workspace || row.id === task.id))
      .map(note => ({ note, row })))
    .sort((a, b) => Number(b.row.id === task.id) - Number(a.row.id === task.id) || b.note.at - a.note.at).slice(0, 128)
    .map(({ note, row }, index) => {
      const words = terms(row.title + ' ' + note.text)
      let hits = 0
      for (const word of words) if (query.has(word)) hits++
      return { note, row, similarity: hits / Math.sqrt(Math.max(1, words.size * query.size)), score: 1 / (10 + index) }
    }).filter(item => item.row.id === task.id || item.similarity > 0)
  candidates.sort((a, b) => b.similarity - a.similarity)
  candidates.forEach((item, index) => {
    if (item.similarity) item.score += 1 / (10 + index)
    if (item.row.id === task.id) item.score += .15
  })
  const result: Array<{ note: JournalEntry; title: string }> = []
  const seen = new Set<string>()
  for (const { note, row } of candidates.sort((a, b) => b.score - a.score)) {
    const key = note.text.trim().normalize('NFKC').toLowerCase()
    const cost = note.text.length + row.title.length + 24
    if (seen.has(key) || cost > budget) continue
    seen.add(key)
    result.push({ note, title: row.title })
    budget -= cost
    if (result.length === 6) break
  }
  return result
}

/** Share intent and optional time pattern only. No path bindings, grants, history or live trigger. */
export function portableDraft(task: TaskRecord): string {
  const cron = task.schedule?.cron ?? task.suggestedCron
  return JSON.stringify({ format: 'ningbainb/workflow@1', title: task.title, prompt: task.prompt,
    ...(cron && isValidCron(cron) ? { cron } : {}) }, null, 2)
}

export function readPortableDraft(text: string): { title: string; prompt: string; cron?: string } | undefined {
  if (text.length > 32_768) return
  try {
    const row = JSON.parse(text.replace(/^\uFEFF/u, ''))
    if (!row || row.format !== 'ningbainb/workflow@1' || Object.keys(row).some(k => !['format','title','prompt','cron'].includes(k))
      || typeof row.title !== 'string' || !row.title.trim() || row.title.length > 240
      || typeof row.prompt !== 'string' || row.prompt.length > 16_000
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/u.test(row.title + row.prompt)
      || (row.cron !== undefined && (typeof row.cron !== 'string' || row.cron.length > 80 || !isValidCron(row.cron)))) return
    return { title: row.title.trim(), prompt: row.prompt.trim(), ...(row.cron ? { cron: row.cron } : {}) }
  } catch { return }
}
