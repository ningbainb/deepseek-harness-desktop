import WorkflowEngine from 'dsh-legacy-workflow-ptc'
import { workflowContext } from './context.mjs'

export * from 'dsh-legacy-workflow-ptc'

export default class DesktopWorkflowEngine extends WorkflowEngine {
  start(request) {
    // Read the live caller context, then invoke the pinned engine on a
    // per-run receiver. Inheriting the Cordis service proxy here would
    // redirect its event callbacks back to the unadapted caller context.
    const engine = Object.create(WorkflowEngine.prototype, {
      ctx: { value: workflowContext(this.ctx) },
      config: { value: this.config },
    })
    return super.start.call(engine, request)
  }
}
