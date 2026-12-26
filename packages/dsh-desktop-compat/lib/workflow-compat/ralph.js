import { t as workflowContext } from "../context-BFUl7RC6.js";
import { apply as apply$1 } from "dsh-legacy-tool-ralph";
export * from "dsh-legacy-tool-ralph";
//#region src/workflow-compat/ralph.mjs
function apply(ctx, config) {
	return apply$1(workflowContext(ctx), config);
}
//#endregion
export { apply };
