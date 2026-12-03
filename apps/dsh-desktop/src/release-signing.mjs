import { appendFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const CERTIFICATE_SOURCES = ['CSC_LINK', 'WIN_CSC_LINK', 'CSC_NAME']

function certificateSource(environment) {
  return CERTIFICATE_SOURCES.find(name => {
    const value = environment?.[name]
    return typeof value === 'string' && value.trim().length > 0
  })
}

function requiredSigningValue(value) {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (normalized === 'true' || normalized === '1') return true
  if (normalized === '' || normalized === 'false' || normalized === '0') return false
  throw new TypeError('REQUIRE_SIGNING must be true or false')
}

/** Report configuration without returning certificate material. */
export function releaseSigningConfiguration(environment = process.env) {
  const required = requiredSigningValue(environment?.REQUIRE_SIGNING)
  const source = certificateSource(environment)
  return Object.freeze({ required, configured: source !== undefined, source })
}

/** Enforce certificate presence only when a caller deliberately enables release signing. */
export function assertSigningConfiguration(environment = process.env) {
  const configuration = releaseSigningConfiguration(environment)
  if (configuration.required && !configuration.configured) {
    throw new Error('REQUIRE_SIGNING=true requires CSC_LINK, WIN_CSC_LINK, or CSC_NAME')
  }
  return configuration
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = process.env.GITHUB_OUTPUT
  if (!output) throw new Error('GITHUB_OUTPUT is required for Desktop signing policy')
  const required = certificateSource(process.env) !== undefined
  await appendFile(output, 'required=' + required + '\n', 'utf8')
}
