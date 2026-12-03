import { readFile } from 'node:fs/promises'

const workerFiles = [
  'index.mjs',
  'admin-auth.mjs',
  'admin-dashboard.mjs',
  'release-analytics.mjs',
  'analytics-service.mjs',
  'analytics-sql.mjs',
  'analytics-rollup.mjs',
  'cost-mode-summary.mjs',
  'update-diagnostics-summary.mjs',
]
const desktopFiles = [
  'cost-mode-events.mjs',
  'update-diagnostics.mjs',
  'product-telemetry-policy.mjs',
  'feature-telemetry.mjs',
]
const desktopPath = '../../dsh-desktop/src/'

/** Build the flat module set used by Cloudflare's multipart upload. */
export async function readWorkerUploadModules() {
  const worker = workerFiles.map(async file => {
    let source = await readFile(new URL('../src/' + file, import.meta.url), 'utf8')
    for (const shared of desktopFiles) source = source.replaceAll(desktopPath + shared, './' + shared)
    return { file, source }
  })
  const desktop = desktopFiles.map(async file => ({
    file,
    source: await readFile(new URL(desktopPath + file, import.meta.url), 'utf8'),
  }))
  return Promise.all([...worker, ...desktop])
}
