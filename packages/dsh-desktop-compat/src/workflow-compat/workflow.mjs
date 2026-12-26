import { apply as register } from 'dsh-legacy-tool-workflow'
import { workflowContext } from './context.mjs'

export * from 'dsh-legacy-tool-workflow'

export function apply(ctx, config) {
  return register(workflowContext(ctx), config)
}
