import type { ModelCatalogModel, ModelReasoning, ModelSelection } from '@deepseek-ai/dsh-api-session-controller/types'

/** Retain the current effort for the same route. A new route starts at the catalog default. */
export function selectionForModel(
  option: { provider: string; model: ModelCatalogModel },
  current: ModelSelection | null,
  reasoningEffort?: string,
): ModelSelection {
  const effort = reasoningEffort
    ?? (current?.provider === option.provider && current.model === option.model.id
      ? current.reasoningEffort
      : option.model.reasoning?.defaultEffort)
  return {
    provider: option.provider,
    model: option.model.id,
    ...(effort === undefined ? {} : { reasoningEffort: effort }),
  }
}

export interface ModelReasoningChoice {
  key: string
  effort?: string
  label: string
  description?: string
}

export function projectModelReasoning(reasoning: ModelReasoning | undefined, selected: string | undefined, defaultLabel: string) {
  const effectiveEffort = selected ?? reasoning?.defaultEffort
  const choices: ModelReasoningChoice[] = []
  if (!reasoning) return { effectiveEffort, currentLabel: undefined, choices }
  if (reasoning.defaultEffort === undefined) choices.push({ key: 'provider-default', label: defaultLabel })
  for (const effort of reasoning.efforts) {
    choices.push({ key: `effort:${effort.id}`, effort: effort.id, label: effort.name,
      ...(effort.description === undefined ? {} : { description: effort.description }) })
  }
  const currentLabel = effectiveEffort === undefined
    ? defaultLabel
    : choices.find(choice => choice.effort === effectiveEffort)?.label ?? effectiveEffort
  return { effectiveEffort, currentLabel, choices }
}
