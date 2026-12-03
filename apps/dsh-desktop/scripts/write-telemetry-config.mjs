import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeJsonAtomic } from '../src/atomic-write-adapter.mjs'
import { parseTelemetryEndpoint, TELEMETRY_CONFIG_FILE_NAME } from '../src/telemetry-config.mjs'

const [flag, path, ...extra] = process.argv.slice(2)
if (flag !== undefined && (flag !== '--output' || !path || extra.length)) {
  throw new Error('Usage: node write-telemetry-config.mjs [--output <path>]')
}
const output = path === undefined
  ? fileURLToPath(new URL('../build/' + TELEMETRY_CONFIG_FILE_NAME, import.meta.url))
  : resolve(path)
const input = process.env.DSH_TELEMETRY_ENDPOINT
if (!input?.trim()) throw new Error('Repository variable DSH_TELEMETRY_ENDPOINT is required')
const endpoint = parseTelemetryEndpoint(input)
if (!endpoint) throw new Error('DSH_TELEMETRY_ENDPOINT must be a credential-free HTTPS URL ending exactly in /v1/events')
await writeJsonAtomic(output, { endpoint, officialBuild: true })
