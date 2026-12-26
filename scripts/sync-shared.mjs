#!/usr/bin/env node
'use strict'

/**
 * Mirror shared modules into independently shipped applications and packages.
 * Edit the source under shared/ and commit its generated consumer copies.
 * The CI drift check validates the contents of each published copy.
 *
 * Usage:
 *   node scripts/sync-shared.mjs             # rewrite every consumer copy
 *   node scripts/sync-shared.mjs --check     # fail when any copy drifts
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = resolve(SCRIPT_DIR, '..')
/**
 * The sync manifest: every shared-module copy this repo carries. Sources
 * live exactly once under shared/; consumers import the committed copy.
 */
const MANIFEST = [
  {
    file: 'desktop-release-version.mjs',
    source: 'shared/desktop/desktop-release-version.mjs',
    targets: ['apps/dsh-desktop/src/desktop-release-version.mjs', 'website/desktop-release-version.mjs'],
  },
  {
    file: 'release-downloads.mjs',
    source: 'shared/desktop/release-downloads.mjs',
    targets: ['apps/dsh-desktop/src/release-downloads.mjs', 'website/release-downloads.mjs'],
  },
  {
    file: 'aside-messages.ts', source: 'shared/workbench/aside-messages.ts',
    targets: ['dsh-web-ui-settings', 'dsh-remote-web-ui'].map(pkg => `packages/${pkg}/src/client/aside-messages.ts`),
  },
  {
    file: 'SessionAside.tsx', source: 'shared/workbench/SessionAside.tsx',
    targets: ['dsh-web-ui-settings', 'dsh-remote-web-ui'].map(pkg => `packages/${pkg}/src/client/SessionAside.tsx`),
  },
  {
    file: 'local-host.ts', source: 'shared/workbench/local-host.ts',
    targets: ['dsh-agent-inbox', 'dsh-remote-web-ui'].map(pkg => `packages/${pkg}/src/workbench/local-host.ts`),
  },
  {
    file: 'types.ts', source: 'shared/workbench/types.ts',
    targets: [
      ...['dsh-agent-inbox', 'dsh-task-board', 'dsh-remote-web-ui', 'dsh-pet'].map(pkg => `packages/${pkg}/src/workbench/types.ts`),
      'packages/dsh-im-hub/src/core/workbench-contract.ts',
    ],
  },
  {
    file: 'use-activity.ts', source: 'shared/workbench/use-activity.ts',
    targets: ['dsh-agent-inbox', 'dsh-remote-web-ui', 'dsh-pet'].map(pkg => `packages/${pkg}/src/workbench/use-activity.ts`),
  },
  {
    file: 'config-field.ts',
    source: 'shared/host/config-field.ts',
    targets: ['dsh-live-stats', 'dsh-remote-web-ui', 'dsh-task-board']
      .map(pkg => `packages/${pkg}/src/host/config-field.ts`),
  },
  {
    file: 'task-scheduler-contract.ts',
    source: 'shared/host/task-scheduler-contract.ts',
    targets: [
      'packages/dsh-task-board/src/core/task-scheduler-contract.ts',
      'packages/dsh-desktop-compat/src/task-scheduler-contract.ts',
    ],
  },
  {
    file: 'growth-memory-idle.ts',
    source: 'shared/host/growth-memory-idle.ts',
    targets: ['packages/dsh-memory/src/core/growth-memory-idle.ts', 'packages/dsh-task-board/src/core/growth-memory-idle.ts'],
  },
  {
    file: 'growth-report.ts',
    source: 'shared/host/growth-report.ts',
    targets: [
      'packages/dsh-memory/src/core/growth-report.ts',
      'packages/dsh-task-board/src/core/growth-report.ts',
      'packages/dsh-web-ui-settings/src/client/growth-report.ts',
    ],
  },
  {
    file: 'delegated-cost.ts',
    source: 'shared/host/delegated-cost.ts',
    targets: [
      'packages/dsh-value-mode/src/core/delegated-cost.ts',
      'packages/dsh-live-stats/src/delegated-cost.ts',
      'packages/dsh-task-board/src/core/delegated-cost.ts',
    ],
  },
  {
    file: 'relay-delivery.ts',
    source: 'shared/host/relay-delivery.ts',
    targets: ['packages/dsh-web-ui-settings/src/core/relay-delivery.ts', 'packages/dsh-desktop-compat/src/relay-delivery.ts'],
  },
  {
    file: 'relay-response.ts',
    source: 'shared/host/relay-response.ts',
    targets: ['packages/dsh-web-ui-settings/src/core/relay-response.ts', 'packages/dsh-live-stats/src/relay-response.ts'],
  },
  {
    file: 'request-tariff.ts',
    source: 'shared/host/request-tariff.ts',
    targets: [
      'packages/dsh-value-mode/src/core/request-tariff.ts',
      'packages/dsh-live-stats/src/request-tariff.ts',
      'packages/dsh-task-board/src/core/request-tariff.ts',
    ],
  },
  {
    file: 'task-run-model-meter.ts',
    source: 'shared/host/task-run-model-meter.ts',
    targets: [
      'packages/dsh-task-board/src/core/task-run-model-meter.ts',
      'packages/dsh-desktop-compat/src/task-run-model-meter.ts',
    ],
  },
  {
    file: 'loopback-hostname.ts',
    source: 'shared/host/loopback-hostname.ts',
    targets: ['dsh-remote-web-ui', 'dsh-web-ui-settings'].map(pkg => `packages/${pkg}/src/loopback-hostname.ts`),
  },
  {
    file: 'loopback-request.ts',
    source: 'shared/host/loopback-request.ts',
    targets: [
      ...['dsh-aionui-panel', 'dsh-git-graph', 'dsh-task-board', 'dsh-local-search']
        .map(pkg => `packages/${pkg}/src/host/loopback-request.ts`),
      ...['dsh-ssh', 'dsh-desktop-compat', 'dsh-memory'].map(pkg => `packages/${pkg}/src/loopback-request.ts`),
    ],
  },
  {
    file: 'no-referrer-json-response.ts',
    source: 'shared/host/no-referrer-json-response.ts',
    targets: [
      'packages/dsh-remote-web-ui/src/json-response.ts',
      ...['dsh-web-ui-settings', 'dsh-ssh'].map(pkg => `packages/${pkg}/src/host/no-referrer-json-response.ts`),
    ],
  },
  {
    file: 'no-store-json-response.ts',
    source: 'shared/host/no-store-json-response.ts',
    targets: [
      'packages/dsh-desktop-compat/src/json-response.ts',
      ...['dsh-im-hub', 'dsh-win-control', 'nbfast'].map(pkg => `packages/${pkg}/src/host/no-store-json-response.ts`),
    ],
  },
  {
    file: 'private-json-response.ts',
    source: 'shared/host/private-json-response.ts',
    targets: ['dsh-live-stats', 'dsh-memory', 'dsh-task-board', 'dsh-web-ui-settings']
      .map(pkg => `packages/${pkg}/src/host/private-json-response.ts`),
  },
  {
    file: 'private-settings-file.ts',
    source: 'shared/host/private-settings-file.ts',
    targets: ['nbfast', 'dsh-im-hub', 'dsh-win-control'].map(pkg => `packages/${pkg}/src/host/private-settings-file.ts`),
  },
  {
    file: 'sqlite-worker.ts', source: 'shared/host/sqlite-worker.ts',
    targets: [
      'packages/dsh-local-search/src/host/sqlite-worker.ts',
      'packages/dsh-memory/src/sqlite-worker.ts',
      'packages/dsh-task-board/src/host/sqlite-worker.ts',
      'packages/dsh-chat-artifacts/src/host/sqlite-worker.ts',
    ],
  },
  {
    file: 'sqlite-worker-runtime.ts', source: 'shared/host/sqlite-worker-runtime.ts',
    targets: ['dsh-local-search', 'dsh-memory', 'dsh-task-board', 'dsh-chat-artifacts'].map(pkg => `packages/${pkg}/src/host/sqlite-worker-runtime.ts`),
  },
  {
    file: 'private-sqlite.ts', source: 'shared/host/private-sqlite.ts',
    targets: [
      ...['dsh-memory', 'dsh-task-board', 'dsh-chat-artifacts'].map(pkg => `packages/${pkg}/src/host/private-sqlite.ts`),
      'packages/dsh-value-mode/src/private-sqlite.ts',
    ],
  },
  {
    file: 'desktop-credential-storage.ts',
    source: 'shared/host/desktop-credential-storage.ts',
    targets: ['packages/dsh-ssh/src/desktop-credential-storage.ts', 'packages/dsh-im-hub/src/host/desktop-credential-storage.ts'],
  },
  {
    file: 'get-host-service.ts',
    source: 'shared/host/get-host-service.ts',
    targets: ['nbfast', 'dsh-im-hub', 'dsh-win-control'].map(pkg => `packages/${pkg}/src/core/get-host-service.ts`),
  },
  {
    file: 'plain-record.mjs',
    source: 'shared/host/plain-record.mjs',
    targets: ['apps/dsh-desktop/src/plain-record.mjs', 'packages/dsh-desktop-compat/src/plain-record.mjs'],
  },
  {
    file: 'agent-shell-permission-contract.mjs',
    source: 'shared/host/agent-shell-permission-contract.mjs',
    targets: [
      'apps/dsh-desktop/src/agent-shell-permission-contract.mjs',
      'packages/dsh-desktop-compat/src/agent-shell-permission-contract.mjs',
    ],
  },
  {
    file: 'ordered-file-operation.mjs',
    source: 'shared/host/ordered-file-operation.mjs',
    targets: [
      'apps/dsh-desktop/src/ordered-file-operation.mjs',
      'packages/dsh-desktop-compat/src/ordered-file-operation.mjs',
      'packages/dsh-ssh/src/ordered-file-operation.mjs',
    ],
  },
  {
    file: 'sdk-file-lock-recovery.mjs',
    source: 'shared/host/sdk-file-lock-recovery.mjs',
    targets: ['apps/dsh-desktop/src/sdk-file-lock-recovery.mjs', 'packages/dsh-desktop-compat/src/sdk-file-lock-recovery.mjs'],
  },
  {
    file: 'file-lock-receipt.mjs',
    source: 'shared/host/file-lock-receipt.mjs',
    targets: ['apps/dsh-desktop/src/file-lock-receipt.mjs', 'packages/dsh-desktop-compat/src/file-lock-receipt.mjs'],
  },
  {
    file: 'publish-exclusive-file.mjs',
    source: 'shared/host/publish-exclusive-file.mjs',
    targets: [
      'apps/dsh-desktop/src/publish-exclusive-file.mjs',
      'packages/dsh-ssh/src/publish-exclusive-file.mjs',
    ],
  },
  {
    file: 'desktop-market-skin-state.mjs',
    source: 'shared/host/desktop-market-skin-state.mjs',
    targets: [
      'apps/dsh-desktop/src/desktop-market-skin-state.mjs',
      'packages/dsh-desktop-compat/src/desktop-market-skin-state.mjs',
    ],
  },
  {
    file: 'desktop-profile-identity.mjs',
    source: 'shared/host/desktop-profile-identity.mjs',
    targets: [
      'apps/dsh-desktop/src/desktop-profile-identity.mjs',
      'packages/dsh-desktop-compat/src/desktop-profile-identity.mjs',
      'packages/dsh-local-search/src/host/desktop-profile-identity.mjs',
      'packages/dsh-win-control/src/host/desktop-profile-identity.mjs',
    ],
  },
  {
    file: 'desktop-profile-patch-contract.mjs',
    source: 'shared/host/desktop-profile-patch-contract.mjs',
    targets: [
      'apps/dsh-desktop/src/desktop-profile-patch-contract.mjs',
      'packages/dsh-desktop-compat/src/desktop-profile-patch-contract.mjs',
    ],
  },
  {
    file: 'repair-path.mjs',
    source: 'shared/host/repair-path.mjs',
    targets: ['apps/dsh-desktop/src/repair-path.mjs', 'packages/dsh-desktop-repair/src/repair-path.mjs'],
  },
  {
    file: 'sidebar-entry-anchor.ts',
    source: 'shared/client/sidebar-entry-anchor.ts',
    targets: ['dsh-ssh', 'dsh-task-board', 'dsh-web-ui-all', 'dsh-live-stats']
      .map(pkg => `packages/${pkg}/src/client/sidebar-entry-anchor.ts`),
  },
  {
    file: 'sse-stream.ts',
    source: 'shared/client/sse-stream.ts',
    targets: [
      'packages/dsh-desktop-client-hmr/src/core/sse-stream.ts',
      'packages/dsh-llm-antigravity/src/client/sse-stream.ts',
    ],
  },
  ...['preset-schema.ts', 'preset-registry.ts', 'sync.ts'].map(file => ({
    file,
    source: `shared/host/presets/${file}`,
    targets: ['dsh-liangshen', 'dsh-value-mode'].map(pkg => `packages/${pkg}/src/${file}`),
  })),
  {
    file: 'feature-telemetry.ts',
    source: 'shared/client/feature-telemetry.ts',
    targets: ['dsh-web-ui-settings', 'dsh-aionui-panel'].map(pkg => `packages/${pkg}/src/client/feature-telemetry.ts`),
  },
  {
    file: 'model-selection.ts', source: 'shared/client/model-selection.ts',
    targets: ['packages/dsh-model-preferences/src/core/model-selection.ts', 'packages/dsh-remote-web-ui/src/mobile/model-selection.ts'],
  },
  {
    file: 'plugin-presentation.ts',
    source: 'shared/client/plugin-presentation.ts',
    targets: [
      'packages/dsh-web-ui-settings/src/client/plugin-presentation.ts',
      'packages/dsh-chat-artifacts/src/client/plugin-presentation.ts',
      'packages/dsh-remote-web-ui/src/mobile/plugin-presentation.ts',
    ],
  },
  {
    file: 'settings-form.ts',
    source: 'shared/client/settings/settings-form.ts',
    targets: ['dsh-pet', 'dsh-task-board', 'dsh-remote-web-ui', 'dsh-live-stats', 'dsh-particle-theme', 'dsh-tool-describe-image']
      .map(pkg => `packages/${pkg}/src/client/settings-form.ts`),
  },
  {
    file: 'PluginSettingsCard.tsx',
    source: 'shared/client/settings/PluginSettingsCard.tsx',
    targets: ['dsh-pet', 'dsh-task-board', 'dsh-remote-web-ui', 'dsh-live-stats', 'dsh-particle-theme', 'dsh-tool-describe-image']
      .map(pkg => `packages/${pkg}/src/client/PluginSettingsCard.tsx`),
  },
  {
    file: 'settings-card.module.css',
    source: 'shared/client/settings/settings-card.module.css',
    targets: ['dsh-pet', 'dsh-task-board', 'dsh-remote-web-ui', 'dsh-live-stats', 'dsh-particle-theme', 'dsh-tool-describe-image']
      .map(pkg => `packages/${pkg}/src/client/settings-card.module.css`),
  },
  {
    file: 'workspace-directory.ts',
    source: 'shared/host/workspace-directory.ts',
    targets: [
      ...['dsh-agent-inbox', 'dsh-aionui-panel', 'dsh-checkpoints', 'dsh-doc-ingest', 'dsh-git-graph',
        'dsh-im-hub', 'dsh-local-search', 'dsh-utility-kit'].map(pkg => `packages/${pkg}/src/host/workspace-directory.ts`),
      'packages/dsh-desktop-compat/src/workspace-directory.ts',
    ],
  },
  {
    file: 'workspace-git-env.ts',
    source: 'shared/host/workspace-git-env.ts',
    targets: ['dsh-aionui-panel', 'dsh-git-graph'].map(pkg => `packages/${pkg}/src/host/workspace-git-env.ts`),
  },
  {
    file: 'safe-child-environment.ts',
    source: 'shared/host/safe-child-environment.ts',
    targets: [
      ...['dsh-checkpoints', 'dsh-llm-antigravity']
        .map(pkg => `packages/${pkg}/src/core/safe-child-environment.ts`),
      ...['dsh-agent-inbox', 'dsh-win-control', 'nbfast'].map(pkg => `packages/${pkg}/src/host/safe-child-environment.ts`),
      'packages/dsh-remote-web-ui/src/safe-child-environment.ts',
    ],
  },
  {
    file: 'native-workspace-watcher.ts',
    source: 'shared/host/native-workspace-watcher.ts',
    targets: [
      'packages/dsh-aionui-panel/src/host/native-workspace-watcher.ts',
      'packages/dsh-checkpoints/src/core/native-workspace-watcher.ts',
      'packages/dsh-desktop-compat/src/folder-watch-native.ts',
    ],
  },
  {
    file: 'poll-guard.ts',
    source: 'shared/host/poll-guard.ts',
    targets: [
      'packages/dsh-git-graph/src/host/poll-guard.ts',
      'packages/dsh-aionui-panel/src/host/poll-guard.ts',
    ],
  },
  {
    file: 'dsh-home.ts',
    source: 'shared/host/dsh-home.ts',
    targets: [
      'packages/dsh-pet/src/dsh-home.ts',
      'packages/dsh-liangshen/src/dsh-home.ts',
      'packages/dsh-value-mode/src/dsh-home.ts',
    ],
  },
]

/** One source-to-consumer copy step. */
export function copyEntries(root = REPO_ROOT) {
  return MANIFEST.flatMap(entry => entry.targets.map(target => ({
    source: join(root, entry.source),
    target: join(root, target),
    file: entry.file,
    sourceRel: entry.source,
  })))
}

/** Generated-file header prepended to every copy. */
export function headerFor(file, sourceRel = `shared/client/settings/${file}`) {
  const body = `Generated by scripts/sync-shared.mjs from ${sourceRel}. Do not edit this copy; edit the shared source and run "node scripts/sync-shared.mjs".`
  return file.endsWith('.css') ? `/* ${body} */` : `// ${body}`
}

/** Render a consumer copy from its shared source. */
export function renderCopy(sourceText, file, sourceRel) {
  return `${headerFor(file, sourceRel)}
${sourceText}`
}

/** Recover the shared source text from a rendered copy (undefined when the header is missing or mangled). */
export function stripHeader(rendered, file, sourceRel) {
  const header = headerFor(file, sourceRel)
  if (!rendered.startsWith(header)) return undefined
  const separator = rendered.slice(header.length).match(/^\r?\n/u)?.[0]
  if (separator === undefined) return undefined
  return rendered.slice(header.length + separator.length)
}

/** Yield the same actionable differences to the read-only check and the writer. */
async function* driftedCopies(root) {
  for (const { source, target, file, sourceRel } of copyEntries(root)) {
    const sourceText = await readFile(source, 'utf8')
    let rendered
    try {
      rendered = await readFile(target, 'utf8')
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    const body = rendered === undefined ? undefined : stripHeader(rendered, file, sourceRel)
    if (body === sourceText) continue
    let reason = 'content drifted from shared source'
    if (rendered === undefined) reason = 'missing'
    else if (body === undefined) reason = 'header missing or mangled'
    yield { target, file, sourceRel, sourceText, reason }
  }
}

/** Write only missing or drifted consumers. Returns the number of files written. */
export async function applySync(root = REPO_ROOT) {
  let written = 0
  for await (const { target, file, sourceRel, sourceText } of driftedCopies(root)) {
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, renderCopy(sourceText, file, sourceRel))
    written += 1
  }
  return written
}

/** Compare every copy against its source. Returns the drifted entries. */
export async function checkSync(root = REPO_ROOT) {
  const drift = []
  for await (const { target, reason } of driftedCopies(root)) {
    drift.push({ target, reason })
  }
  return drift
}

async function main() {
  const mode = process.argv[2]
  if (mode === '--check') {
    const drift = await checkSync()
    if (drift.length > 0) {
      for (const entry of drift) {
        console.error(`[sync-shared] drift: ${entry.target} (${entry.reason})`)
      }
      console.error(`[sync-shared] ${drift.length} consumer copy(ies) out of sync; run "node scripts/sync-shared.mjs"`)
      process.exit(1)
    }
    console.log('[sync-shared] all consumer copies in sync')
    return
  }
  if (mode !== undefined) {
    console.error('usage: node scripts/sync-shared.mjs [--check]')
    process.exit(2)
  }
  const written = await applySync()
  console.log(`[sync-shared] wrote ${written} consumer copies`)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
