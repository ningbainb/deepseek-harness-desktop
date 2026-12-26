import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'

// Only the retired workflow engine requests structured results. DSH 0.4
// returns final content blocks instead. Keep the result absent on failure,
// cancellation or an invalid answer so the engine treats the child as failed.
function structuredResult(result, schema, signal) {
  if (signal?.aborted || result.stopReason !== 'completed' || !Array.isArray(result.output)) return result
  const text = result.output.filter(block => block.type === 'text').map(block => block.text).join('').trim()
  if (text.length === 0 || text.length > 1_048_576) return result
  try {
    const value = JSON.parse(text)
    if (validateJsonSchemaValue(schema, value).length === 0) return { ...result, structured: value }
  } catch { /* Do not forward an invalid report or log the child's output. */ }
  return result
}

function workflowSubagents(service) {
  return {
    getProvider(name) {
      const provider = service.getProvider(name)
      if (!provider) return undefined
      // This capability belongs to the adapter. Preserve the real provider's
      // inheritance flag, which Ralph checks before starting a fresh child.
      return { inheritsParentContext: provider.inheritsParentContext, capabilities: { ...provider.capabilities, outputSchema: true } }
    },
    async startActivation(request) {
      const { outputSchema, ...input } = request
      if (outputSchema === undefined) return service.startActivation(input)
      const run = await service.startActivation({
        ...input,
        prompt: [...input.prompt, {
          type: 'text',
          text: `Return only one JSON object matching this schema in your final reply. Do not use Markdown fences.\n${JSON.stringify(outputSchema)}`,
        }],
      })
      return {
        childId: run.childId,
        result: run.result.then(result => structuredResult(result, outputSchema, input.signal)),
        dispose: () => run.dispose(),
      }
    },
  }
}

/** Keep all adaptation local to the three pinned workflow plugins. */
export function workflowContext(ctx) {
  return new Proxy(ctx, {
    get(target, key) {
      if (key === 'subagents') return workflowSubagents(target.subagents)
      if (key === 'systemPrompt') {
        const prompt = target.systemPrompt
        return {
          section: row => prompt.section(row),
          getSectionOrder(name) {
            if (name === 'TOOL_WORKFLOW' || name === 'TOOL_RALPH') {
              return prompt.getSectionOrder('TOOL_SUBAGENT') + (name === 'TOOL_WORKFLOW' ? 1 : 2)
            }
            return prompt.getSectionOrder(name)
          },
        }
      }
      return Reflect.get(target, key)
    },
  })
}
