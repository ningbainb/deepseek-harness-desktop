/** Retain the current effort for the same route. A new route starts at the catalog default. */
export function selectionForModel(option, current, reasoningEffort) {
    const effort = reasoningEffort
        ?? (current?.provider === option.provider && current.model === option.model.id
            ? current.reasoningEffort
            : option.model.reasoning?.defaultEffort);
    return {
        provider: option.provider,
        model: option.model.id,
        ...(effort === undefined ? {} : { reasoningEffort: effort }),
    };
}
export function projectModelReasoning(reasoning, selected, defaultLabel) {
    const effectiveEffort = selected ?? reasoning?.defaultEffort;
    const choices = [];
    if (!reasoning)
        return { effectiveEffort, currentLabel: undefined, choices };
    if (reasoning.defaultEffort === undefined)
        choices.push({ key: 'provider-default', label: defaultLabel });
    for (const effort of reasoning.efforts) {
        choices.push({ key: `effort:${effort.id}`, effort: effort.id, label: effort.name,
            ...(effort.description === undefined ? {} : { description: effort.description }) });
    }
    const currentLabel = effectiveEffort === undefined
        ? defaultLabel
        : choices.find(choice => choice.effort === effectiveEffort)?.label ?? effectiveEffort;
    return { effectiveEffort, currentLabel, choices };
}
