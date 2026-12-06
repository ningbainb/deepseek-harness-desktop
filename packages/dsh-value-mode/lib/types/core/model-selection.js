import { isCompleteModelRoute, isConfigured } from "./config.js";
export function isRouteConfigured(route) {
    return isCompleteModelRoute(route);
}
export async function checkRouteAvailability(llm, route) {
    return readRouteAvailability(llm, route);
}
function readRouteAvailability(llm, route) {
    if (!isCompleteModelRoute(route)) {
        return 'unconfigured';
    }
    if (!llm) {
        // If LLM runtime is not available yet, assume ready if configured
        return 'ready';
    }
    try {
        return llm.listProviders().some(provider => provider.id === route.provider) ? 'ready' : 'unavailable';
    }
    catch {
        return 'unavailable';
    }
}
export async function assessValueModeHealth(config, llm) {
    return readValueModeHealth(config, llm);
}
export function readValueModeHealth(config, llm) {
    if (!config || !config.enabled) {
        const configured = isConfigured(config);
        return {
            status: 'disabled',
            executorHealth: isRouteConfigured(config?.executor) ? 'ready' : 'unconfigured',
            expertHealth: isRouteConfigured(config?.expert) ? 'ready' : 'unconfigured',
            reason: configured ? undefined : 'Models not yet configured',
        };
    }
    const executorHealth = readRouteAvailability(llm, config.executor);
    const expertHealth = readRouteAvailability(llm, config.expert);
    if (executorHealth === 'unconfigured' || expertHealth === 'unconfigured') {
        return {
            status: 'unconfigured',
            executorHealth,
            expertHealth,
            reason: 'Configuration incomplete',
        };
    }
    if (executorHealth === 'unavailable' || expertHealth === 'unavailable') {
        return {
            status: 'degraded',
            executorHealth,
            expertHealth,
            reason: executorHealth === 'unavailable' ? 'Executor model provider unavailable' : 'Expert model provider unavailable',
        };
    }
    return {
        status: 'active',
        executorHealth: 'ready',
        expertHealth: 'ready',
    };
}
