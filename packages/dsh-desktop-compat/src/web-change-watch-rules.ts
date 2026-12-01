import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  diffWatchText, MAX_EXCERPT_LENGTH, MAX_TEXT_BYTES, normalizeWatchPage, publicWatchUrl, watchContentHash,
  type WatchDifference,
} from './web-change-watch-content.ts'

const MAX_RULES = 16
const MAX_HISTORY = 20
const MAX_CHECKS_PER_TICK = 4
const MIN_INTERVAL_MINUTES = 15
const MAX_INTERVAL_MINUTES = 7 * 24 * 60
const MAX_STATE_BYTES = 6 * 1024 * 1024
const MINUTE_MS = 60_000
const ownerPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u
const hashPattern = /^[0-9a-f]{64}$/u

export interface PublicWebWatchFetch {
  /** The provider must enforce this HTTPS origin and public address policy before every request. */
  fetch(url: string, signal: AbortSignal): Promise<{ html: string; url: string }>
}

interface ChangeRecord extends WatchDifference {
  at: number
  previousHash: string
  currentHash: string
}

interface RuleSummary {
  id: string
  url: string
  intervalMinutes: number
  nextCheckAt: number
  lastCheckedAt?: number
  lastChangedAt?: number
  baselineReady: boolean
  problem?: string
}

interface WatchRule extends Omit<RuleSummary, 'baselineReady' | 'lastChangedAt'> {
  owner: string
  snapshot?: { text: string; hash: string }
  history: ChangeRecord[]
}

function intervalAllowed(minutes: number): boolean {
  return Number.isInteger(minutes) && minutes >= MIN_INTERVAL_MINUTES && minutes <= MAX_INTERVAL_MINUTES
}

function unsigned(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0
}

function isChange(value: unknown): value is ChangeRecord {
  if (!value || typeof value !== 'object') return false
  const entry = value as ChangeRecord
  return unsigned(entry.at) && [entry.offset, entry.removedLength, entry.addedLength].every(size => unsigned(size) && size <= MAX_TEXT_BYTES)
    && [entry.previousHash, entry.currentHash].every(hash => typeof hash === 'string' && hashPattern.test(hash))
    && [entry.removed, entry.added].every(text => typeof text === 'string' && text.length <= MAX_EXCERPT_LENGTH * 2 && [...text].length <= MAX_EXCERPT_LENGTH)
}

function isRule(value: unknown): value is WatchRule {
  if (!value || typeof value !== 'object') return false
  const entry = value as WatchRule
  try {
    return typeof entry.id === 'string' && idPattern.test(entry.id) && typeof entry.owner === 'string' && ownerPattern.test(entry.owner)
      && typeof entry.url === 'string' && publicWatchUrl(entry.url).href === entry.url && intervalAllowed(entry.intervalMinutes)
      && unsigned(entry.nextCheckAt) && (entry.lastCheckedAt === undefined || unsigned(entry.lastCheckedAt))
      && (entry.problem === undefined || typeof entry.problem === 'string' && entry.problem.length <= 160)
      && (entry.snapshot === undefined || !!entry.snapshot && typeof entry.snapshot.text === 'string' && entry.snapshot.text.length > 0
        && Buffer.byteLength(entry.snapshot.text) <= MAX_TEXT_BYTES && entry.snapshot.hash === watchContentHash(entry.snapshot.text))
      && Array.isArray(entry.history) && entry.history.length <= MAX_HISTORY && entry.history.every(isChange)
  } catch {
    return false
  }
}

function summary(rule: WatchRule): RuleSummary {
  const { id, url, intervalMinutes, nextCheckAt, lastCheckedAt, problem, snapshot, history } = rule
  const lastChangedAt = history.at(-1)?.at
  return { id, url, intervalMinutes, nextCheckAt, baselineReady: snapshot !== undefined,
    ...(lastCheckedAt === undefined ? {} : { lastCheckedAt }),
    ...(lastChangedAt === undefined ? {} : { lastChangedAt }),
    ...(problem === undefined ? {} : { problem }),
  }
}

export class WebChangeWatchRules {
  private rules?: WatchRule[]
  private queue: Promise<unknown> = Promise.resolve()
  private work?: Promise<void>
  private active?: { id: string; controller: AbortController }
  private stopped = false

  constructor(
    private readonly file: string,
    private readonly fetcher: PublicWebWatchFetch,
    private readonly ownerAllowed: (owner: string) => boolean,
    private readonly now = Date.now,
  ) {}

  stop(): void {
    this.stopped = true
    this.active?.controller.abort()
  }

  async create(owner: string, input: string, intervalMinutes: number, signal: AbortSignal,
    approve: (url: string, intervalMinutes: number) => Promise<boolean>): Promise<RuleSummary> {
    this.requireOwner(owner)
    const url = publicWatchUrl(input).href
    if (!intervalAllowed(intervalMinutes)) throw new Error('Choose a check interval between 15 and 10080 minutes.')
    signal.throwIfAborted()
    if (!await approve(url, intervalMinutes)) throw new Error('The webpage watch was not approved.')
    return this.enqueue(async () => {
      const rules = await this.load()
      this.requireOwner(owner)
      signal.throwIfAborted()
      if (rules.length >= MAX_RULES) throw new Error('This profile already has 16 webpage watches.')
      if (rules.some(rule => rule.owner === owner && rule.url === url)) throw new Error('This webpage is already watched.')
      const rule = { id: randomUUID(), owner, url, intervalMinutes, nextCheckAt: this.now(), history: [] }
      await this.save([...rules, rule])
      return summary(rule)
    })
  }

  list(owner: string): Promise<RuleSummary[]> {
    return this.enqueue(async () => {
      const rules = await this.load()
      this.requireOwner(owner)
      return rules.filter(rule => rule.owner === owner).map(summary)
    })
  }

  history(owner: string, id: string): Promise<{ rule: RuleSummary; changes: ChangeRecord[] }> {
    return this.enqueue(async () => {
      const rules = await this.load()
      this.requireOwner(owner)
      const rule = rules.find(entry => entry.owner === owner && entry.id === id)
      if (!rule) throw new Error('The webpage watch was not found.')
      return { rule: summary(rule), changes: rule.history.map(entry => ({ ...entry })).reverse() }
    })
  }

  remove(owner: string, id: string, signal: AbortSignal): Promise<boolean> {
    return this.enqueue(async () => {
      const rules = await this.load()
      this.requireOwner(owner)
      signal.throwIfAborted()
      const next = rules.filter(rule => rule.owner !== owner || rule.id !== id)
      if (next.length === rules.length) return false
      if (this.active?.id === id) this.active.controller.abort()
      await this.save(next)
      return true
    })
  }

  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve()
    return this.work ??= this.checkDue().finally(() => { this.work = undefined })
  }

  private async checkDue(): Promise<void> {
    const ids = await this.enqueue(async () => {
      const now = this.now()
      return (await this.load()).filter(rule => rule.nextCheckAt <= now && this.ownerAllowed(rule.owner))
        .sort((left, right) => left.nextCheckAt - right.nextCheckAt || left.id.localeCompare(right.id, 'en'))
        .slice(0, MAX_CHECKS_PER_TICK).map(rule => rule.id)
    })
    for (const id of ids) {
      if (this.stopped) return
      const rule = await this.enqueue(async () => (await this.load()).find(entry => entry.id === id))
      if (!rule || this.stopped || !this.ownerAllowed(rule.owner)) continue
      const controller = new AbortController()
      this.active = { id, controller }
      try {
        const result = await this.readPage(rule, controller.signal)
        await this.enqueue(async () => {
          const rules = await this.load()
          if (this.stopped || controller.signal.aborted || !this.ownerAllowed(rule.owner) || !rules.some(entry => entry.id === id)) return
          const at = this.now()
          const updated = { ...rule, lastCheckedAt: at, nextCheckAt: at + rule.intervalMinutes * MINUTE_MS }
          if (typeof result === 'string') {
            updated.problem = result
          } else {
            delete updated.problem
            updated.snapshot = result
            if (rule.snapshot && rule.snapshot.hash !== result.hash) {
              const change = { at, previousHash: rule.snapshot.hash, currentHash: result.hash, ...diffWatchText(rule.snapshot.text, result.text) }
              updated.history = [...rule.history, change].slice(-MAX_HISTORY)
            }
          }
          await this.save(rules.map(entry => entry.id === id ? updated : entry))
        })
      } finally {
        this.active = undefined
      }
    }
  }

  private async readPage(rule: WatchRule, signal: AbortSignal): Promise<NonNullable<WatchRule['snapshot']> | string> {
    let page: Awaited<ReturnType<PublicWebWatchFetch['fetch']>>
    try {
      page = await this.fetcher.fetch(rule.url, signal)
    } catch {
      return 'The controlled public HTTPS request failed.'
    }
    try {
      if (publicWatchUrl(page.url).origin !== publicWatchUrl(rule.url).origin) {
        return 'The response is outside the approved HTTPS origin.'
      }
      const text = normalizeWatchPage(page.html)
      return { text, hash: watchContentHash(text) }
    } catch {
      return 'The webpage returned invalid, empty, or oversized content.'
    }
  }

  private requireOwner(owner: string): void {
    if (this.stopped || !ownerPattern.test(owner) || !this.ownerAllowed(owner)) {
      throw new Error('Webpage watches require an authorized Desktop owner.')
    }
  }

  private async load(): Promise<WatchRule[]> {
    if (this.rules !== undefined) return this.rules
    const stats = await lstat(this.file).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return undefined
    })
    if (stats === undefined) return this.rules = []
    if (!stats.isFile() || stats.size > MAX_STATE_BYTES) throw new Error('Webpage watch state is invalid.')
    const value = JSON.parse(await readFile(this.file, 'utf8')) as { version?: unknown; rules?: unknown } | null
    if (value?.version !== 1 || !Array.isArray(value.rules) || value.rules.length > MAX_RULES || !value.rules.every(isRule)
      || new Set(value.rules.map(rule => rule.id)).size !== value.rules.length) throw new Error('Webpage watch state is invalid.')
    return this.rules = value.rules
  }

  private async save(rules: WatchRule[]): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    const temp = this.file + '.' + randomUUID() + '.tmp'
    try {
      await writeFile(temp, JSON.stringify({ version: 1, rules }), { flag: 'wx', mode: 0o600 })
      await rename(temp, this.file)
      this.rules = rules
    } finally {
      await unlink(temp).catch(() => {})
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation, operation)
    this.queue = next.catch(() => {})
    return next
  }
}
