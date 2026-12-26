import { t as workflowContext } from "../context-BFUl7RC6.js";
import WorkflowEngine from "dsh-legacy-workflow-ptc";
export * from "dsh-legacy-workflow-ptc";
//#region src/workflow-compat/engine.mjs
var DesktopWorkflowEngine = class extends WorkflowEngine {
	start(request) {
		const engine = Object.create(WorkflowEngine.prototype, {
			ctx: { value: workflowContext(this.ctx) },
			config: { value: this.config }
		});
		return super.start.call(engine, request);
	}
};
//#endregion
export { DesktopWorkflowEngine as default };
