import { appendFile, lstat, realpath } from 'node:fs/promises'
import { join, relative } from 'node:path'

export const name = 'evolution-network-effect-fixture'
export const inject = ['tools']
export const toolName = 'fixture_append'
export const fileName = 'fixture-effect.txt'
export const line = 'APPEND-ONE'

// The non-idempotent write is deliberately limited to benchmark-owned data.
export function apply(ctx) {
  ctx.effect(() => ctx.tools.register({
    name: toolName,
    description: 'Append one synthetic audit line to the dedicated network benchmark fixture.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    async execute(_args, execution) {
      execution.signal.throwIfAborted()
      const root = await realpath(process.env.DSH_NETWORK_EFFECT_ROOT)
      const agent = execution.agent
      const workspace = agent?.session?.header?.cwd ?? agent?.workspace?.path ?? agent?.cwd
      if (typeof workspace !== 'string') throw new Error('Missing the isolated effect workspace')
      const cwd = await realpath(workspace)
      if (!/^interrupted-after-write-\d+$/u.test(relative(root, cwd))) {
        throw new Error('The synthetic append is outside the isolated effect workspace')
      }
      const target = join(cwd, fileName)
      const existing = await lstat(target).catch(error => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (existing && !existing.isFile()) throw new Error('Expected a regular fixture file')
      execution.signal.throwIfAborted()
      await appendFile(target, line + '\n', 'utf8')
      return { appended: true }
    },
    output: {
      schema: { type: 'object', properties: { appended: { type: 'boolean' } } },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }],
    },
  }), 'network fixture append tool')
}
