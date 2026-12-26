import { validateJsonSchemaValue } from "@deepseek-ai/dsh-tools";
//#region src/workflow-compat/context.mjs
function structuredResult(result, schema, signal) {
	if (signal?.aborted || result.stopReason !== "completed" || !Array.isArray(result.output)) return result;
	const text = result.output.filter((block) => block.type === "text").map((block) => block.text).join("").trim();
	if (text.length === 0 || text.length > 1048576) return result;
	try {
		const value = JSON.parse(text);
		if (validateJsonSchemaValue(schema, value).length === 0) return {
			...result,
			structured: value
		};
	} catch {}
	return result;
}
function workflowSubagents(service) {
	return {
		getProvider(name) {
			const provider = service.getProvider(name);
			if (!provider) return void 0;
			return {
				inheritsParentContext: provider.inheritsParentContext,
				capabilities: {
					...provider.capabilities,
					outputSchema: true
				}
			};
		},
		async startActivation(request) {
			const { outputSchema, ...input } = request;
			if (outputSchema === void 0) return service.startActivation(input);
			const run = await service.startActivation({
				...input,
				prompt: [...input.prompt, {
					type: "text",
					text: `Return only one JSON object matching this schema in your final reply. Do not use Markdown fences.\n${JSON.stringify(outputSchema)}`
				}]
			});
			return {
				childId: run.childId,
				result: run.result.then((result) => structuredResult(result, outputSchema, input.signal)),
				dispose: () => run.dispose()
			};
		}
	};
}
/** Keep all adaptation local to the three pinned workflow plugins. */
function workflowContext(ctx) {
	return new Proxy(ctx, { get(target, key) {
		if (key === "subagents") return workflowSubagents(target.subagents);
		if (key === "systemPrompt") {
			const prompt = target.systemPrompt;
			return {
				section: (row) => prompt.section(row),
				getSectionOrder(name) {
					if (name === "TOOL_WORKFLOW" || name === "TOOL_RALPH") return prompt.getSectionOrder("TOOL_SUBAGENT") + (name === "TOOL_WORKFLOW" ? 1 : 2);
					return prompt.getSectionOrder(name);
				}
			};
		}
		return Reflect.get(target, key);
	} });
}
//#endregion
export { workflowContext as t };
