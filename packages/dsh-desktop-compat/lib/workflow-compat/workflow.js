import { t as workflowContext } from "../context-BFUl7RC6.js";
import { apply as apply$1 } from "dsh-legacy-tool-workflow";
export * from "dsh-legacy-tool-workflow";
//#region src/workflow-compat/workflow.mjs
function apply(ctx, config) {
	return apply$1(workflowContext(ctx), config);
}
//#endregion
export { apply };
