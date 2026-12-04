import { lstat, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { runOrderedFileOperation } from './ordered-file-operation.mjs'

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
}

/** Read and publish a profile's approved watch rules without overwriting another writer. */
export class WatchRuleStore<Rule extends { id: string }> {
  private cached?: { identity: string; rules: readonly Rule[] }

  constructor(private readonly file: string, private readonly format: RuleFormat<Rule>) {}

  read(): Promise<readonly Rule[]> {
    return runOrderedFileOperation(this.file, target => this.readCommitted(target))
  }

  update<Result>(change: (current: readonly Rule[]) => RuleChange<Rule, Result> | Promise<RuleChange<Rule, Result>>): Promise<Result> {
    return runOrderedFileOperation(this.file, async target => {
      await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      return withFileLock(target, async () => {
        const current = await this.readCommitted(target)
        const { next, result } = await change(current)
        if (next !== undefined && next !== current) {
          const content = JSON.stringify(this.format.encode(next))
          if (Buffer.byteLength(content) > this.format.maxBytes) throw new Error(this.format.invalidState)
          await writeFileAtomic(target, content, { mode: 0o600 })
          this.cached = undefined
        }
        return result
      })
    })
  }

  private async readCommitted(target: string): Promise<readonly Rule[]> {
    const stats = await lstat(target, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    if (stats === undefined) {
      this.cached = undefined
      return []
    }
    if (!stats.isFile() || stats.size > this.format.maxBytes) throw new Error(this.format.invalidState)
    const identity = [stats.dev, stats.ino, stats.size, stats.mtimeNs, stats.ctimeNs].join(':')
    if (this.cached?.identity === identity) return this.cached.rules

    const content = await readFile(target, 'utf8')
    let rules: unknown
    try { rules = this.format.decode(JSON.parse(content)) } catch { throw new Error(this.format.invalidState) }
    if (!Array.isArray(rules) || rules.length > this.format.maxRules || !rules.every(this.format.isRule)
      || new Set(rules.map(rule => rule.id)).size !== rules.length) throw new Error(this.format.invalidState)
    this.cached = { identity, rules }
    return rules
  }
}
