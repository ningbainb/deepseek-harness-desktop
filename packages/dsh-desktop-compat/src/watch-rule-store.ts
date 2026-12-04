import { constants, type BigIntStats } from 'node:fs'
import { lstat, mkdir, open } from 'node:fs/promises'
import { dirname } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { runOrderedFileOperation } from './ordered-file-operation.mjs'
import { readSizedFile } from './read-sized-file.ts'

interface RuleFormat<Rule> {
  decode: (document: unknown) => unknown
  encode: (rules: readonly Rule[]) => unknown
  isRule: (value: unknown) => value is Rule
  maxRules: number
  maxBytes: number
  invalidState: string
}

interface RuleChange<Rule, Result> {
  result: Result
  next?: readonly Rule[]
  /** Throw for a rejected user action, or return false to discard a background result. */
  beforePublish?: () => boolean | void
}

function sameFile(left: BigIntStats, right: BigIntStats): boolean {
  return right.isFile() && left.dev === right.dev && left.ino === right.ino && left.size === right.size
}

function sameContents(left: Buffer | undefined, right: Buffer | undefined): boolean {
  return left === undefined ? right === undefined : right !== undefined && left.equals(right)
}

/** Read and publish a profile's approved watch rules without overwriting another writer. */
export class WatchRuleStore<Rule extends { id: string }> {
  private cached?: { bytes: Buffer; rules: readonly Rule[] }

  constructor(private readonly file: string, private readonly format: RuleFormat<Rule>) {}

  read(): Promise<readonly Rule[]> {
    return runOrderedFileOperation(this.file, async target => this.decode(await this.readBytes(target)))
  }

  update<Result>(change: (current: readonly Rule[], isCurrent: () => Promise<boolean>) =>
    RuleChange<Rule, Result> | Promise<RuleChange<Rule, Result>>): Promise<Result> {
    return runOrderedFileOperation(this.file, async target => {
      await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      return withFileLock(target, async () => {
        const bytes = await this.readBytes(target)
        const current = this.decode(bytes)
        const isCurrent = async () => sameContents(bytes, await this.readBytes(target))
        const { next, result, beforePublish } = await change(current, isCurrent)
        if (next !== undefined && next !== current) {
          const content = JSON.stringify(this.format.encode(next))
          if (Buffer.byteLength(content) > this.format.maxBytes) throw new Error(this.format.invalidState)
          if (!await isCurrent()) throw new Error('Watch rules changed during the update. Retry the operation.')
          if (beforePublish?.() === false) return result
          await writeFileAtomic(target, content, { mode: 0o600 })
          this.cached = undefined
        }
        return result
      })
    })
  }

  private async readBytes(target: string): Promise<Buffer | undefined> {
    const stats = await lstat(target, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    if (stats === undefined) return undefined
    if (!stats.isFile() || stats.size > this.format.maxBytes) throw new Error(this.format.invalidState)
    const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const file = await open(target, flags)
    try {
      const before = await file.stat({ bigint: true })
      if (!sameFile(stats, before)) throw new Error(this.format.invalidState)
      const bytes = await readSizedFile(file, Number(before.size))
      const after = await file.stat({ bigint: true })
      const current = await lstat(target, { bigint: true })
      if (!bytes || !sameFile(before, after) || !sameFile(stats, current)
        || stats.mtimeNs !== current.mtimeNs || stats.ctimeNs !== current.ctimeNs
        || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) throw new Error(this.format.invalidState)
      return bytes
    } finally {
      await file.close()
    }
  }

  private decode(bytes: Buffer | undefined): readonly Rule[] {
    if (bytes === undefined) {
      this.cached = undefined
      return []
    }
    if (this.cached?.bytes.equals(bytes)) return this.cached.rules

    let rules: unknown
    try { rules = this.format.decode(JSON.parse(bytes.toString('utf8'))) } catch { throw new Error(this.format.invalidState) }
    if (!Array.isArray(rules) || rules.length > this.format.maxRules || !rules.every(this.format.isRule)
      || new Set(rules.map(rule => rule.id)).size !== rules.length) throw new Error(this.format.invalidState)
    this.cached = { bytes, rules }
    return rules
  }
}
