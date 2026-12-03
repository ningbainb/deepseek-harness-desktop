import { readFile as readFileDefault } from 'node:fs/promises'
import { join } from 'node:path'

const CONFIG_FILE_NAME = 'telemetry-config.json'

export function isTelemetryConfiguration(value) {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && Object.keys(value).length === 2
    && Object.hasOwn(value, 'endpoint')
    && typeof value.endpoint === 'string'
    && Object.hasOwn(value, 'officialBuild')
    && typeof value.officialBuild === 'boolean'
}

export function parseTelemetryEndpoint(value, { allowLocalHttp = false } = {}) {
  if (typeof value !== 'string') return undefined
  const source = value.trim()
  if (!/^https?:\/\/[^/\\?#\s]+/iu.test(source) || source.includes('?') || source.includes('#')) return undefined
  let endpoint
  try {
    endpoint = new URL(source)
  } catch {
    return undefined
  }
  const localHttp = allowLocalHttp
    && endpoint.protocol === 'http:'
    && (endpoint.hostname === '127.0.0.1' || endpoint.hostname === 'localhost' || endpoint.hostname === '::1')
  if (endpoint.protocol !== 'https:' && !localHttp) return undefined
  if (endpoint.username || endpoint.password) return undefined
  if (endpoint.pathname !== '/v1/events') return undefined
  return endpoint.href
}

export async function resolveTelemetryEndpoint({
  isPackaged,
  resourcesPath,
  readFile = readFileDefault,
  testEndpoint,
  automatedRun = false,
}) {
  if (testEndpoint !== undefined) return parseTelemetryEndpoint(testEndpoint, { allowLocalHttp: true })
  if (automatedRun) return undefined
  if (isPackaged !== true || typeof resourcesPath !== 'string' || resourcesPath.length === 0) return undefined
  let configuration
  try {
    configuration = JSON.parse(await readFile(join(resourcesPath, CONFIG_FILE_NAME), 'utf8'))
  } catch {
    return undefined
  }
  if (!isTelemetryConfiguration(configuration) || configuration.officialBuild !== true || configuration.endpoint.length === 0) return undefined
  return parseTelemetryEndpoint(configuration.endpoint)
}

export const TELEMETRY_CONFIG_FILE_NAME = CONFIG_FILE_NAME
