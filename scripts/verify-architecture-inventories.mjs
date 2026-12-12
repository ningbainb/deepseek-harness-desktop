import { existsSync, globSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const TRANSPORT_FIELDS = Object.freeze([
  'pluginId', 'sourcePath', 'endpoint', 'method', 'requestSchema', 'responseSchema',
  'kind', 'authPrincipal', 'workspaceScope', 'callerSurfaces',
  'cancellationAndLimits', 'v4Target', 'migrationTest', 'owner',
])
const DATA_FIELDS = Object.freeze([
  'domain', 'owner', 'sourceLocation', 'schema', 'destination', 'identifierMapping',
  'action', 'consistency', 'validation', 'rollbackBoundary',
])
const NATIVE_FIELDS = Object.freeze(['module', 'capability', 'process', 'version', 'abiPolicy', 'acceptance'])
const REQUIRED_ROUTE_SOURCES = Object.freeze([
  'packages/dsh-aionui-panel/',
  'packages/dsh-agent-inbox/',
  'packages/dsh-chat-artifacts/',
  'packages/dsh-desktop-compat/',
  'packages/dsh-git-graph/',
  'packages/dsh-live-stats/',
  'packages/dsh-local-search/',
  'packages/dsh-memory/',
  'packages/dsh-pet/',
  'packages/dsh-remote-web-ui/src/index.ts',
  'packages/dsh-ssh/',
  'packages/dsh-task-board/',
  'packages/dsh-tool-describe-image/',
  'packages/dsh-web-ui-settings/',
  'packages/skins/skin-center/',
])
const REQUIRED_LOCAL_ROUTES = Object.freeze([
  { pluginId: 'im-hub-admin', anchor: '/api/dsh-im-hub/state', source: 'packages/dsh-im-hub/src/index.ts' },
  { pluginId: 'im-hub-webhook', anchor: '/api/dsh-im-hub/webhook/generic', source: 'packages/dsh-im-hub/src/index.ts' },
  { pluginId: 'im-hub-wecom', anchor: '/api/dsh-im-hub/webhook/wecom', source: 'packages/dsh-im-hub/src/index.ts' },
  { pluginId: 'nbfast', anchor: '/api/nbfast/state', source: 'packages/nbfast/src/index.ts' },
  { pluginId: 'nbfast', anchor: '/api/dsh-fast-ops/state', source: 'packages/nbfast/src/index.ts' },
  { pluginId: 'dsh-win-control', anchor: '/api/dsh-win-control/state', source: 'packages/dsh-win-control/src/index.ts' },
  { pluginId: 'dsh-llm-antigravity', endpoint: '/api/dsh-antigravity-cli', source: 'packages/dsh-llm-antigravity/src/index.ts' },
  { pluginId: 'pet-state', anchor: '/api/pet/state', source: 'packages/dsh-pet/src/routes.ts' },
  { pluginId: 'pairing-management', anchor: '/api/pair/issue', source: 'packages/dsh-remote-web-ui/src/routes.ts' },
  { pluginId: 'pairing-bootstrap', anchor: '/api/pair/accept', source: 'packages/dsh-remote-web-ui/src/routes.ts' },
  { pluginId: 'pairing-bootstrap', anchor: '/api/pair/status', source: 'packages/dsh-remote-web-ui/src/routes.ts' },
  { pluginId: 'remote-web-ui', anchor: '/api/pair/heartbeat', source: 'packages/dsh-remote-web-ui/src/routes.ts' },
  { pluginId: 'mobile-shell', anchor: '/m', source: 'packages/dsh-remote-web-ui/src/mobile-routes.ts' },
  { pluginId: 'embedded-profile-update', anchor: '/api/update/run', source: 'packages/dsh-remote-web-ui/src/update-routes.ts' },
  { pluginId: 'desktop-acp', endpoint: '/api/dsh-acp/*', source: 'packages/dsh-desktop-compat/src/acp/acp-routes.ts' },
  { pluginId: 'desktop-connectors', endpoint: '/api/dsh-connectors/*', source: 'packages/dsh-desktop-compat/src/connectors/connector-routes.ts' },
  { pluginId: 'workspace-attachments', endpoint: '/aionui-panel/attachments', source: 'packages/dsh-aionui-panel/src/index.ts' },
  { pluginId: 'relay-handoff', endpoint: '127.0.0.1:<ephemeral>/complete', source: 'packages/dsh-web-ui-settings/src/relay-connect.ts' },
  { pluginId: 'ssh-local-forward', anchor: '127.0.0.1:<local-port>', source: 'packages/dsh-ssh/src/engine/tunnel.ts' },
  { pluginId: 'dsh-checkpoints', endpoint: '/api/dsh-checkpoints/*', source: 'packages/dsh-checkpoints/src/host/routes.ts' },
  { pluginId: 'dsh-privacy-shield', endpoint: '/api/dsh-privacy-shield/*', source: 'packages/dsh-privacy-shield/src/index.ts' },
  { pluginId: 'workbench-host-catalog', endpoint: '/api/remote/dsh-hosts', source: 'packages/dsh-remote-web-ui/src/hosts/route.ts' },
  { pluginId: 'desktop-session-aside', endpoint: '/api/remote/session-aside', source: 'packages/dsh-remote-web-ui/src/session-aside.ts' },
])
const DATA_DOMAINS = Object.freeze([
  'sessions-and-attachments', 'workspaces', 'model-providers', 'api-and-oauth-credentials',
  'memory-and-personal-prompt', 'user-scope', 'plugin-config-and-source', 'skills-and-presets',
  'tasks-runs-evidence', 'automation', 'ssh-qq-remote', 'window-theme-preferences', 'local-search-index',
  'workspace-checkpoints', 'privacy-policy', 'workbench-host-bookmarks', 'im-channel-settings',
  'nbfast-settings', 'windows-control-settings', 'desktop-control-center', 'conversation-import-ledger',
  'desktop-data-relocation', 'desktop-migration-snapshots', 'desktop-update-check-cadence', 'desktop-dock-nudge',
  'desktop-legacy-full-user-trust', 'desktop-repair-incidents', 'desktop-plugin-recovery', 'desktop-encrypted-sync', 'desktop-browser-component',
  'acp-workbench-state', 'document-parse-cache', 'model-provider-egress', 'desktop-market-skin-state',
  'personal-routines-and-folder-watch', 'webpage-watch-rules', 'file-organizer-journal', 'private-app-storage',
  'desktop-agent-wsl-policy', 'desktop-runtime-port-hint', 'office-connector-credentials', 'office-connector-configuration',
  'task-run-feedback', 'task-delivery-checklists', 'local-task-review', 'private-skill-candidate-versions',
  'private-skill-evaluation-receipts', 'private-skill-trial-versions',
])

function parse(root, path) {
  return JSON.parse(readFileSync(resolve(root, path), 'utf8'))
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0
}

// Inspect actual production registration calls. A package can also import WebRoute
// types or describe required service shapes without exposing a route of its own.
function registersHostRoute(path) {
  const source = readFileSync(path, 'utf8')
  if (!/\b(?:webServer|connection)\b/.test(source)) return false
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest)
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text
      const receiver = node.expression.expression
      const name = ts.isIdentifier(receiver) ? receiver.text : ts.isPropertyAccessExpression(receiver) ? receiver.name.text : undefined
      if (name === 'webServer' && (method === 'register' || method === 'route')) return true
      if (method === 'register' && name === 'fetch' && ts.isPropertyAccessExpression(receiver)) {
        const connection = receiver.expression
        if ((ts.isIdentifier(connection) && connection.text === 'connection') ||
            (ts.isPropertyAccessExpression(connection) && connection.name.text === 'connection')) return true
      }
    }
    return ts.forEachChild(node, visit)
  }
  return visit(file) === true
}

function checkUnlistedRouteOwners(root, localSources, errors) {
  const packages = resolve(root, 'packages')
  if (!existsSync(packages)) return
  const owned = [...localSources]
  for (const src of globSync(['*/src', 'skins/*/src'], { cwd: packages })) {
    const owner = 'packages/' + dirname(src).replaceAll('\\', '/') + '/'
    if (owned.some(path => path.startsWith(owner))) continue
    const cwd = resolve(packages, src)
    const sourceFiles = globSync('**/*.{ts,tsx,mts,cts,js,jsx,cjs,mjs}', { cwd, exclude: ['**/*.d.ts', '**/__tests__/**', '**/*.test.*', '**/*.spec.*'] })
    if (sourceFiles.some(path => registersHostRoute(resolve(cwd, path)))) errors.push(`transport inventory does not own ${owner}`)
  }
}

// Match a concrete operation in the inventory's exact, prefix and grouped paths.
function declaresOperation(endpoint, operation) {
  return endpoint.split(' and ').some(part => {
    const group = /^([^{}]+)\{([^{}]+)\}$/.exec(part)
    const paths = group ? group[2].split(',').map(name => group[1] + name.trim()) : [part]
    return paths.some(path => path === operation || (path.endsWith('/*') && operation.startsWith(path.slice(0, -1))))
  })
}

function validateRows(rows, fields, identity, label, errors) {
  if (!Array.isArray(rows) || rows.length === 0) {
    errors.push(`${label} must contain records`)
    return
  }
  const seen = new Set()
  for (const [index, row] of rows.entries()) {
    for (const field of fields) {
      if (field === 'callerSurfaces') {
        if (!Array.isArray(row[field]) || row[field].length === 0 || row[field].some(item => !nonEmpty(item))) {
          errors.push(`${label}[${index}].${field} must be a non-empty string array`)
        }
      } else if (!nonEmpty(row[field])) errors.push(`${label}[${index}].${field} is required`)
    }
    if (seen.has(row[identity])) errors.push(`${label} has duplicate ${identity} ${row[identity]}`)
    seen.add(row[identity])
  }
}

export function validateArchitectureInventories(root = ROOT) {
  const transport = parse(root, 'docs/architecture/transport-inventory.json')
  const data = parse(root, 'docs/architecture/data-ownership.json')
  const native = parse(root, 'docs/architecture/native-dependency-inventory.json')
  const errors = []
  if (transport.schemaVersion !== 1 || transport.runtimeProviderApiVersion !== 2 || transport.defaultTarget !== 'desktop-private-pipe') {
    errors.push('transport inventory must target RuntimeProvider v2 and desktop-private-pipe')
  }
  validateRows(transport.records, TRANSPORT_FIELDS, 'pluginId', 'transport.records', errors)
  validateRows(data.domains, DATA_FIELDS, 'domain', 'data.domains', errors)
  validateRows(native.records, NATIVE_FIELDS, 'module', 'native.records', errors)

  const localSources = new Set()
  for (const record of transport.records) {
    for (const entry of record.sourcePath.split(';')) {
      const path = entry.trim().replaceAll('\\', '/')
      if (/^@deepseek-ai\/[a-z0-9-]+$/.test(path)) continue
      if (!(/^(?:packages|apps)\//u.test(path)) || path.split('/').includes('..') || !existsSync(resolve(root, path))) {
        errors.push(`transport source is missing or invalid for ${record.pluginId}: ${path}`)
      } else {
        localSources.add(path)
      }
    }
  }
  checkUnlistedRouteOwners(root, localSources, errors)
  for (const { pluginId, endpoint, anchor, source } of REQUIRED_LOCAL_ROUTES) {
    const owners = transport.records.filter(record => {
      const sources = record.sourcePath.split(';').map(path => path.trim().replaceAll('\\', '/'))
      return sources.includes(source) && (anchor ? declaresOperation(record.endpoint, anchor) : record.endpoint === endpoint)
    })
    if (owners.length !== 1 || owners[0].pluginId !== pluginId) {
      errors.push(`${pluginId} must own ${anchor ?? endpoint} from ${source}`)
    }
  }
  for (const path of REQUIRED_ROUTE_SOURCES) {
    const present = path.endsWith('/') ? [...localSources].some(source => source.startsWith(path)) : localSources.has(path)
    if (!present) errors.push(`transport inventory does not own ${path}`)
  }
  for (const record of transport.records) {
    if (!existsSync(resolve(root, record.migrationTest))) errors.push(`transport migration test is missing: ${record.migrationTest}`)
    if (record.status?.includes('adapter') || record.status === 'temporary-adapter') {
      if (!nonEmpty(record.adapterScope) || !nonEmpty(record.exitCondition)) {
        errors.push(`adapter record ${record.pluginId} requires scope and exit condition`)
      }
    }
  }
  const actualDomains = new Set(data.domains.map(domain => domain.domain))
  for (const domain of DATA_DOMAINS) if (!actualDomains.has(domain)) errors.push(`data ownership domain is missing: ${domain}`)
  if (data.migrationImplementation !== 'apps/dsh-desktop/src/community-home-migration.mjs') {
    errors.push('data ownership inventory must identify the executable migration')
  }
  if (!native.records.some(record => record.module === 'node-pty') || !native.records.some(record => record.module === 'pnpm')) {
    errors.push('native inventory must include terminal and profile construction dependencies')
  }
  if (errors.length > 0) throw new Error(errors.join('\n'))
  return Object.freeze({ transports: transport.records.length, dataDomains: data.domains.length, nativeDependencies: native.records.length })
}

if (import.meta.main) {
  try {
    const result = validateArchitectureInventories()
    process.stdout.write(`Validated ${result.transports} transports, ${result.dataDomains} data domains, and ${result.nativeDependencies} native dependencies.\n`)
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
