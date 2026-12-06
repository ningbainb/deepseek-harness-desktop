import type { LlmRuntime } from '@deepseek-ai/dsh-llm'
import type { ModelRouteSelection, ValueModeConfig } from './config.ts'
import { isCompleteModelRoute, isConfigured } from './config.ts'

export type ModelHealthStatus = 'ready' | 'unconfigured' | 'unavailable'

export interface ValueModeHealth {
  status: 'active' | 'disabled' | 'unconfigured' | 'degraded'
  executorHealth: ModelHealthStatus
  expertHealth: ModelHealthStatus
  reason?: string
}

export function isRouteConfigured(route?: ModelRouteSelection): boolean {
  return isCompleteModelRoute(route)
}

export async function checkRouteAvailability(
  llm: LlmRuntime | undefined,
  route?: ModelRouteSelection,
): Promise<ModelHealthStatus> {
  return readRouteAvailability(llm, route)
}

function readRouteAvailability(
  llm: LlmRuntime | undefined,
  route?: ModelRouteSelection,
): ModelHealthStatus {
  if (!isCompleteModelRoute(route)) {
    return 'unconfigured'
  }
  if (!llm) {
    // If LLM runtime is not available yet, assume ready if configured
    return 'ready'
  }
  try {
    return llm.listProviders().some(provider => provider.id === route.provider) ? 'ready' : 'unavailable'
  } catch {
    return 'unavailable'
  }
}

export async function assessValueModeHealth(
  config: ValueModeConfig | undefined,
  llm: LlmRuntime | undefined,
): Promise<ValueModeHealth> {
  return readValueModeHealth(config, llm)
}

export function readValueModeHealth(
  config: ValueModeConfig | undefined,
  llm: LlmRuntime | undefined,
): ValueModeHealth {
  if (!config || !config.enabled) {
    const configured = isConfigured(config)
    return {
      status: 'disabled',
      executorHealth: isRouteConfigured(config?.executor) ? 'ready' : 'unconfigured',
      expertHealth: isRouteConfigured(config?.expert) ? 'ready' : 'unconfigured',
      reason: configured ? undefined : 'Models not yet configured',
    }
  }

  const executorHealth = readRouteAvailability(llm, config.executor)
  const expertHealth = readRouteAvailability(llm, config.expert)

  if (executorHealth === 'unconfigured' || expertHealth === 'unconfigured') {
    return {
      status: 'unconfigured',
      executorHealth,
      expertHealth,
      reason: 'Configuration incomplete',
    }
  }

  if (executorHealth === 'unavailable' || expertHealth === 'unavailable') {
    return {
      status: 'degraded',
      executorHealth,
      expertHealth,
      reason: executorHealth === 'unavailable' ? 'Executor model provider unavailable' : 'Expert model provider unavailable',
    }
  }

  return {
    status: 'active',
    executorHealth: 'ready',
    expertHealth: 'ready',
  }
}
