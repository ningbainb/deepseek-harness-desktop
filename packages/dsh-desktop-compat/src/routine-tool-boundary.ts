import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-tools'

/** Apply only to the individual agent running an approved text-only routine. */
export function installRoutineToolBoundary(agentCtx: Context): void {
  const reason = 'Personal routines can generate text and cannot run tools.'
  agentCtx.tools.restrict({ allow: [] })
  // In 0.4 restrict() masks only inherited tools. Local providers can still
  // contribute programs after setup. The scoped host registry is the final
  // lookup used for both declarations and execution, even after a root reload.
  agentCtx.tools.setHosts?.({
    get: () => undefined,
    getAll: () => [],
    include: () => () => {},
    register: () => { throw new Error(reason) },
  })
  agentCtx.tools.guard(() => reason)
  agentCtx.on('tools/pre-execute', async () => ({ kind: 'deny', reason }), { prepend: true })
}
