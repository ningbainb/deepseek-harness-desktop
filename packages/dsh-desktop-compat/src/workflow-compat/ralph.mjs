import { apply as register } from 'dsh-legacy-tool-ralph'
import { workflowContext } from './context.mjs'

export * from 'dsh-legacy-tool-ralph'

export function apply(ctx, config) {
  return register(workflowContext(ctx), config)
}
