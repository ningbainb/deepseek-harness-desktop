#!/usr/bin/env node
/**
 * Unified Desktop E2E Regression Gate.
 *
 * Runs critical desktop E2E suites sequentially:
 * - Default / --core: Runs core desktop E2E suites (window chrome, settings window,
 *   directory picker, runtime provider, preset deep-link, direct-start/repair unit integration).
 *   Fast, deterministic, and runnable in PR CI.
 * - --full: Runs complete regression (core + packaged suites: terminal, direct-start matrix,
 *   fresh relaunch, personalization cards, model preferences, profile reset, update shutdown,
 *   remote isolation). Required for full release verification.
 *
 * Usage:
 *   node scripts/run-regression-e2e.mjs                        # Core regression
 *   node scripts/run-regression-e2e.mjs --source               # Verify current source and rebuilt plugins
 *   node scripts/run-regression-e2e.mjs --core                 # Core regression
 *   node scripts/run-regression-e2e.mjs --full                 # Full regression
 *   node scripts/run-regression-e2e.mjs --source --daily-skins # Representative skins and DPI for local iteration
 *   node scripts/run-regression-e2e.mjs --shard=1/4            # Run one weighted shard (1-based index)
 *   node scripts/run-regression-e2e.mjs --retry-flaky=1        # Retry failed suites up to N times (0..3)
 *   node scripts/run-regression-e2e.mjs --collect-failures     # Continue running remaining suites on failure
 *   node scripts/run-regression-e2e.mjs --evidence=<path>      # Write JSON QA receipt to <path>
 */

import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { acceptedReleaseIssue } from './release-known-issues.mjs'
import { prepareSourceSkins } from './prepare-source-skins.mjs'
import { parseRetryCount, parseShardSpec, selectShardSuites } from './regression-e2e-shards.mjs'
import { selectSkinRegression, skinRegressionBaseRef, skinRegressionSuiteArgs } from './skin-regression-fixture.mjs'

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(`Usage: node scripts/run-regression-e2e.mjs [options]

Options:
  --core                     Run core regression suites (default)
  --source                   Force source Electron execution and verify source suites
  --full                     Run core + packaged release suites
  --daily-skins              Alias for the default core skin and two-DPI matrix
  --skin-assets-changed      Require the full skin matrix (also detected for local asset edits)
  --save-snapshots           Keep successful skin screenshots and expanded diagnostics
  --shard=<index>/<total>    Run balanced subset shard (1 <= index <= total)
  --retry-flaky=<count>      Retry a failing suite up to <count> times (0..3, default 0)
  --collect-failures         Run all selected suites instead of stopping at first failure
  --evidence=<path>          Write JSON acceptance receipt to <path>
  -h, --help                 Show this help message`)
  process.exit(0)
}

function readOption(name) {
  const prefix = `--${name}=`
  const inline = process.argv.find((argument) => argument.startsWith(prefix))
  if (inline !== undefined) return inline.slice(prefix.length)
  const index = process.argv.indexOf(`--${name}`)
  if (index >= 0 && index + 1 < process.argv.length) return process.argv[index + 1]
  return undefined
}

const verifyWorkspaceOrigins = async () => (await import('./verify-workspace-origins.mjs')).verifyWorkspaceOrigins()
const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const IS_FULL = process.argv.includes('--full')
const SKIN_REGRESSION = selectSkinRegression(process.argv, {
  worktree: resolve(APP_DIR, '../..'),
  baseRef: skinRegressionBaseRef(process.env),
  release: process.env.DSH_DESKTOP_E2E_RELEASE === '1' || process.env.GITHUB_REF_TYPE === 'tag',
})
const COLLECT_FAILURES = process.argv.includes('--collect-failures')
const SOURCE_ONLY = process.argv.includes('--source')
const SHARD = parseShardSpec(readOption('shard') ?? process.env.DSH_DESKTOP_E2E_SHARD)
const RETRY_FLAKY = parseRetryCount(readOption('retry-flaky') ?? process.env.DSH_DESKTOP_E2E_RETRY_FLAKY)
const ACCEPT_KNOWN_DPI = process.argv.includes('--accept-known-dpi-position-3.4.0')
const VERSION = JSON.parse(readFileSync(resolve(APP_DIR, 'package.json'), 'utf8')).version
const ACCEPT_STREAM_TIMING = process.argv.includes(`--accept-stream-frame-timing-${VERSION}`)
const ACCEPT_INITIAL_RUNTIME_STOP = process.argv.includes(`--accept-initial-runtime-stop-${VERSION}`)
const acceptedIssues = []
const flakySuites = []
const receiptArgument = process.argv.find((argument) => argument.startsWith('--evidence='))
const RECEIPT_PATH = receiptArgument
  ? resolve(process.cwd(), receiptArgument.slice('--evidence='.length))
  : (process.env.DSH_DESKTOP_E2E_RECEIPT ? resolve(process.env.DSH_DESKTOP_E2E_RECEIPT) : undefined)
// QA uses isolated data and must also leave the host's link association intact.
process.env.DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION = '1'
if (SOURCE_ONLY) {
  process.env.DSH_DESKTOP_E2E_SOURCE = '1'
  delete process.env.DSH_DESKTOP_E2E_EXECUTABLE
}

const defaultPackagedExe = resolve(APP_DIR, 'dist', 'win-unpacked', 'DeepSeek Harness Desktop.exe')
if (!SOURCE_ONLY && !process.env.DSH_DESKTOP_E2E_EXECUTABLE && existsSync(defaultPackagedExe)) {
  process.env.DSH_DESKTOP_E2E_EXECUTABLE = defaultPackagedExe
  console.log(`Auto-detected packaged desktop executable: ${defaultPackagedExe}`)
}


const CORE_SUITES = [
  {
    // Measure the healthy cold shutdown before Electron GUI fixtures consume shared Runner resources.
    name: 'Runtime Provider & IPC Services',
    script: 'scripts/verify-runtime-provider.mjs',
    args: [],
  },
  ...(SOURCE_ONLY && process.platform === 'win32' ? [{
    name: 'Privacy Shield: Kernel Telemetry and Hardware Probes',
    script: 'scripts/verify-privacy-traffic.mjs',
    args: [],
  }, {
    name: 'Privacy Shield: Managed MCP Proxy and Recovery',
    script: 'scripts/verify-privacy-subprocess.mjs',
    args: [],
  }, {
    name: 'Privacy Shield: Native Settings, Session Log and DLP',
    script: 'scripts/verify-privacy-surface.mjs',
    args: [],
  }, {
    name: 'Release Plugins: Native Settings, Prompt Session Isolation and Visible Browser',
    script: 'scripts/verify-release-plugins.mjs',
    args: [],
  }, {
    name: 'Skin Matrix: Native Caption and Footer Geometry, Reachable Collapsed Actions',
    script: 'scripts/verify-sidebar-footer.mjs',
    args: [],
  }] : []),
  {
    name: 'Prediction Shortcut Layout and Visibility (Isolated Chromium Component)',
    script: 'scripts/verify-prediction-hint-layout.mjs',
    args: [],
  },
  {
    name: 'Background Tray Residency, Restoration, Restart and Safe Quit',
    script: 'scripts/verify-background-residency.mjs',
    args: [],
  },
  {
    name: 'Official Defaults, Progressive Streaming and Collapsible Sidebar Tools',
    script: 'scripts/verify-beta-usability.mjs',
    args: [],
  },
  {
    name: 'bai First-user Sign-in, Model Entry and Browser Isolation',
    script: 'scripts/verify-bai-onboarding.mjs',
    args: [],
  },
  {
    name: 'Official Account OAuth and bai Recommendation',
    script: 'scripts/verify-account-skin-chrome.mjs',
    args: [],
  },
  ...(!SOURCE_ONLY || process.platform !== 'win32' ? [{
    name: 'Skin Matrix: Native Caption and Status Bar Geometry',
    script: 'scripts/verify-skin-caption.mjs',
    args: [],
  }] : []),
  {
    name: 'Native Plugin Pages, Preserved Skins and Window Palette',
    script: 'scripts/verify-native-plugin-pages.mjs',
    args: [],
  },
  ...(process.platform === 'win32' ? [{
    name: 'Gemini Native Conversation, Office Statistics, nbfast and Remote Settings',
    script: 'scripts/verify-gemini-remote-settings.mjs',
    args: [],
  }, {
    name: 'Browser Control One-shot Approval under Full Filesystem Permission',
    script: 'scripts/verify-control-approval.mjs',
    args: [],
  }] : []),
  ...(SOURCE_ONLY && process.platform === 'win32' ? [{
    name: 'Approved DSHPLAY Capture and Locator Cache Repair',
    script: 'scripts/verify-control-approval.mjs',
    args: ['--dshplay'],
  }] : []),
  {
    name: 'Settings Availability Before Slow Resources Complete',
    script: 'scripts/verify-settings-readiness.mjs',
    args: [],
  },
  {
    name: 'Optional Prompt Ordering & Once-per-release Lifecycle',
    script: 'scripts/verify-star-prompt.mjs',
    args: [],
  },
  {
    name: 'Extension Dock Settings & Compact Layout',
    script: 'scripts/verify-dock-settings.mjs',
    args: [],
  },
  {
    name: 'Extension Dock Legacy Trust Revocation',
    script: 'scripts/verify-legacy-trust-revocation.mjs',
    args: [],
  },
  {
    name: 'Extension Dock Opaque Surfaces, Contrast and Preserved Navigation',
    script: 'scripts/verify-dock-clarity.mjs',
    args: [],
  },
  {
    name: 'Shared Skill Discovery Root & Skill Center Mount',
    script: 'scripts/verify-skill-discovery.mjs',
    args: [],
  },
  {
    name: 'Embedded Skill Market, Installation Consent and Restart Persistence',
    script: 'scripts/verify-skill-market.mjs',
    args: [],
  },
  {
    name: 'Conversation Skill Menu, Search & Keyboard Selection',
    script: 'scripts/verify-conversation-skills.mjs',
    args: ['--verify-local-import'],
  },
  {
    name: 'Selected Model Balance & Provider Credential Isolation',
    script: 'scripts/verify-selected-balance.mjs',
    args: [],
  },
  {
    name: 'Dock Model Catalog, Selection & Timeout Recovery',
    script: 'scripts/verify-dock-model-catalog.mjs',
    args: [],
  },
  ...(SOURCE_ONLY ? [{
    name: 'Value Mode Model Routing and Reasoning Compatibility',
    script: 'scripts/verify-value-mode-routing.mjs',
    args: ['--verify-expert-terminal'],
  }, {
    name: 'Value Mode Parallel Subagent Delegation',
    script: 'scripts/verify-value-mode-delegation.mjs',
    args: [],
  }] : []),
  {
    name: 'Network Proxy Routing & Recovery',
    script: 'scripts/verify-proxy-routing.mjs',
    args: [],
  },
  {
    name: 'Window Chrome & Geometry',
    script: 'scripts/verify-window-chrome.mjs',
    args: [],
  },
  {
    name: 'Mouse History Within the Runtime',
    script: 'scripts/verify-mouse-history.mjs',
    args: [],
  },
  {
    name: 'Local DSH Host and Offline Registrations',
    script: 'scripts/verify-dsh-host-catalog.mjs',
    args: [],
  },
  ...(SOURCE_ONLY && process.platform === 'win32' ? [{
    name: 'Source Particle Whale Startup and Recovery',
    script: 'scripts/verify-startup-voyage.mjs',
    args: ['--particles'],
  }, {
    name: 'Source SSH Host Trust, Terminal and Relaunch',
    script: 'scripts/verify-packaged-ssh.mjs',
    args: ['--source'],
  }, {
    name: 'Source Composer Scheduling, Companion Panel and Agent Work',
    script: 'scripts/verify-packaged-agent-work.mjs',
    args: ['--source'],
  }, {
    name: 'Source Region Screenshot, Native Shortcut and Conversation Draft Isolation',
    script: 'scripts/verify-region-screenshot.mjs',
    args: [],
  }, {
    name: 'Source Paired Mobile Search, Isolation and Revocation over Loopback',
    script: 'scripts/verify-packaged-remote-lan.mjs',
    args: ['--source'],
  }, {
    name: 'Source Paired Mobile Workbench over the LAN Gateway',
    script: 'scripts/verify-packaged-local-lan-gateway.mjs',
    args: ['--source'],
  }] : []),
  {
    name: 'Settings Window Multi-tab & Resizing',
    script: 'scripts/verify-settings-window.mjs',
    args: [],
  },
  {
    name: 'Native Settings Menu Pointer Input, Link Choices, Shortcuts and Sidebar Cards',
    script: 'scripts/verify-native-settings-interactions.mjs',
    args: [],
  },
  {
    name: 'Long Conversation Scroll & Turn Navigation',
    script: 'scripts/verify-conversation-scroll.mjs',
    args: [],
  },
  {
    name: 'Native DSH Turn Navigation Without Duplicate Controls',
    script: 'scripts/verify-conversation-scroll.mjs',
    args: ['--native-turns', '--native-tabs', '--mode-switch'],
  },
  {
    name: 'Directory Picker & Workspace Import',
    script: 'scripts/verify-directory-picker.mjs',
    args: ['--native-layout'],
  },
  {
    name: 'Real SDK Settings, Third-party Models, Profile Reload and Restart',
    script: 'scripts/verify-runtime-settings-reload.mjs',
    args: process.env.DSH_DESKTOP_E2E_EXECUTABLE ? [
      `--resources=${resolve(dirname(process.env.DSH_DESKTOP_E2E_EXECUTABLE), 'resources')}`,
      `--executable=${resolve(process.env.DSH_DESKTOP_E2E_EXECUTABLE)}`,
    ] : [],
  },
  ...(process.platform === 'win32' ? [{
    name: 'Windows DPI Persistence, Maximize and Explicit Resize',
    script: 'scripts/verify-window-state-dpi.mjs',
    args: [],
  }] : []),
  {
    name: 'Particle Composer Clearance & Multi-window Settings Delivery',
    script: 'scripts/verify-particle-theme.mjs',
    args: [],
  },
  {
    name: 'Preset Deep-Link Protocol Handler',
    script: 'scripts/verify-preset-deep-link.mjs',
    args: [],
  },
  {
    name: 'Real Preset Export, Visible Feedback & Retry',
    script: 'scripts/verify-preset-export.mjs',
    args: [],
  },
  {
    name: 'Chat Artifact Streaming, Sandboxing, Versions and Replay',
    script: 'scripts/verify-chat-artifacts.mjs',
    args: [],
  },
  {
    name: 'Scanned PDF Approval and Bounded Vision Input',
    script: 'scripts/verify-scanned-pdf.mjs',
    args: [],
  },
  ...(SOURCE_ONLY ? [{
    name: 'MCP Apps Standard Bridge, Theme and Write Approval',
    script: 'scripts/verify-mcp-apps.mjs',
    args: [],
  }, {
    name: 'Private App State, Sidebar Pin and DSHAPP Transfer',
    script: 'scripts/verify-private-apps.mjs',
    args: [],
  }, {
    name: 'Conversation Capability Approval, Media Output Undo and Local Table Analysis',
    script: 'scripts/verify-capability-bridge.mjs',
    args: [],
  }, {
    name: 'Conversation Settings and Cross-CLI MCP Sync',
    script: 'scripts/verify-conversation-settings-mcp-sync.mjs',
    args: [],
  }, {
    name: 'Conversation Encrypted BYO Sync and Owner Scope',
    script: 'scripts/verify-encrypted-sync.mjs',
    args: [],
  }, {
    name: 'Personal Routines, Native Folder Rules and Webpage Monitoring',
    script: 'scripts/verify-background-tools.mjs',
    args: SOURCE_ONLY || IS_FULL ? ['--verify-growth-automation'] : [],
    durationHint: SOURCE_ONLY || IS_FULL ? 125 : undefined,
  }, {
    name: 'Task Board User Result Review and Restart',
    script: 'scripts/verify-task-run-feedback.mjs',
    args: [],
  }, {
    name: 'Task Board Authorized Local Recap and Restart',
    script: 'scripts/verify-task-run-feedback.mjs',
    args: ['--verify-device-gate'],
  }, {
    name: 'Task Board Repeated Review and Revocation',
    script: 'scripts/verify-task-run-feedback.mjs',
    args: SOURCE_ONLY || IS_FULL ? ['--verify-evaluation-budget'] : ['--verify-repeated-reviews'],
  }, ...(SOURCE_ONLY || IS_FULL ? [{
    name: 'Desktop Daily and Weekly Growth Report',
    script: 'scripts/verify-task-run-feedback.mjs',
    args: ['--verify-growth-report'],
    durationHint: 80,
  }, {
    name: 'Task Board Automatic Skill Trial and Rollback',
    script: 'scripts/verify-task-run-feedback.mjs',
    args: ['--verify-automatic-skill'],
    durationHint: 95,
  }, {
    name: 'Task Board Frozen Calendar Artifact Evaluation',
    script: 'scripts/verify-task-run-feedback.mjs',
    args: ['--verify-calendar-evaluation'],
    durationHint: 100,
  }, {
    name: 'Task Board Frozen EPUB Artifact Evaluation',
    script: 'scripts/verify-task-run-feedback.mjs',
    args: ['--verify-epub-evaluation'],
    durationHint: 130,
  }, {
    name: 'Task Board Calendar Skill Reflection from Independent Failures',
    script: 'scripts/verify-task-run-feedback.mjs',
    args: ['--verify-calendar-reflection'],
    durationHint: 115,
  }, {
    name: 'Task Board Accepted Execution Model Cost',
    script: 'scripts/verify-task-run-feedback.mjs',
    args: ['--verify-task-model-cost'],
    durationHint: 95,
  }, {
    name: 'Task Board Authorized Idle Skill Optimization',
    script: 'scripts/verify-task-run-feedback.mjs',
    args: ['--verify-idle-skill-optimization'],
    durationHint: 220,
  }, {
    name: 'Task Board Distillation from Verified Tool Outputs',
    script: 'scripts/verify-task-run-feedback.mjs',
    args: ['--verify-skill-distillation'],
    durationHint: 80,
  }, {
    name: 'Task Board Authorized Automatic Skill Drafts',
    script: 'scripts/verify-task-run-feedback.mjs',
    args: ['--verify-automatic-distillation'],
    durationHint: 100,
  }] : []), ...(SOURCE_ONLY && !IS_FULL ? [{
    name: 'Desktop Memory Expiry and Growth Shortcut',
    script: 'scripts/verify-packaged-personalization.mjs',
    args: ['--verify-memory-expiry', '--verify-growth-shortcut'],
    durationHint: 140,
  }] : []), {
    name: 'Local Utility Output and Owner-scoped Downloads',
    script: 'scripts/verify-utility-kit.mjs',
    args: [],
  }, {
    name: 'Local Conversation Search and Workspace Scope',
    script: 'scripts/verify-local-search.mjs',
    args: SOURCE_ONLY || IS_FULL ? ['--verify-memory-version-evidence'] : [],
    durationHint: SOURCE_ONLY || IS_FULL ? 140 : undefined,
  }, ...(SOURCE_ONLY || IS_FULL ? [{
    name: 'Authorized Conversation Growth Evidence',
    script: 'scripts/verify-local-search.mjs',
    args: ['--verify-conversation-growth'],
    durationHint: 110,
  }, ...(process.platform === 'win32' ? [{
    name: 'Authorized Conversation Growth Recovery',
    script: 'scripts/verify-local-search.mjs',
    args: ['--verify-conversation-growth-recovery'],
    durationHint: 140,
  }] : []), {
    name: 'Authorized Idle Conversation Memory Review',
    script: 'scripts/verify-local-search.mjs',
    args: ['--verify-conversation-memory-review'],
    durationHint: 140,
  }] : []), {
    name: 'Conversation Council, Privacy and Usage',
    script: 'scripts/verify-council.mjs',
    args: [],
  }, {
    name: 'Workspace Checkpoints, Native Restore and Undo',
    script: 'scripts/verify-workspace-checkpoints.mjs',
    args: [],
  }, {
    name: 'Source Skin Center Live Apply & Relaunch Persistence',
    script: 'scripts/verify-skin-center.mjs',
    args: [],
  }] : []),
  {
    name: 'Image Admission: Relay Vision and Unconfigured Fallback',
    script: 'scripts/verify-describe-image-adaptation.mjs',
    args: [],
  },
  {
    name: 'Office Connector Credential Publication and Interruption',
    script: '--test',
    args: ['test/connector-publication-recovery.test.mjs'],
  },
  {
    name: 'Encrypted Sync Storage and Interruption',
    script: '--test',
    args: ['test/encrypted-sync.test.mjs', 'test/encrypted-sync-interruption.test.mjs'],
  },
  {
    name: 'Desktop Update Channel & Release Feed',
    script: '--test',
    args: [
      'test/desktop-github-updates.test.mjs',
      'test/packaged-update-config.test.mjs',
      'test/release-channel.test.mjs',
      'test/update-channel-preferences.test.mjs',
      'test/update-check-state.test.mjs',
      'test/update-identity.test.mjs',
      'test/update-mirrors.test.mjs',
      'test/updater.test.mjs',
      'test/telemetry-client.test.mjs',
      'test/product-analytics-state.test.mjs',
      'test/update-analytics-receipt.test.mjs',
      'test/update-diagnostics.test.mjs',
    ],
  },
  {
    name: 'Direct-Start Matrix & Repair Unit Integration',
    script: '--test',
    args: [
      'test/packaged-direct-start-matrix.test.mjs',
      'test/repair-state.test.mjs',
      'test/startup-repair-coordinator.test.mjs',
      'test/runtime-support-policy.test.mjs',
      'test/startup-surface.test.mjs',
      'test/startup-diagnostics.test.mjs',
      'test/log-store.test.mjs',
      'test/notifications.test.mjs',
      'test/repair-agent-integration.test.mjs',
      'test/repair-incident-store.test.mjs',
      'test/automatic-repair-runner.test.mjs',
      'test/session-preservation.test.mjs',
      'test/legacy-session-backend.test.mjs',
      'test/runtime-large-legacy-history.test.mjs',
      'test/runtime-large-v0-history.test.mjs',
      'test/profile-settings-preservation.test.mjs',
      'test/plugin-staging.test.mjs',
      'test/profile-patch-commit.test.mjs',
      'test/profile-migration.test.mjs',
      'test/qqbot.test.mjs',
      'test/plugin-recovery.test.mjs',
      'test/user-plugin-archive.test.mjs',
      'test/package-win-stages.test.mjs',
      'test/runtime-pipe.test.mjs',
      'test/runtime-pipe-framing.test.mjs',
      'test/runtime-history-transport.test.mjs',
      'test/pet-client-polling.test.mjs',
      'test/usage-foot-card.test.mjs',
      'test/maid-hook-handoff.test.mjs',
      'test/skin-asset-refresh.test.mjs',
      'test/skin-regression-fixture.test.mjs',
      'test/packaged-browser-owners.test.mjs',
      'test/pet-installed-canvas.test.mjs',
      'test/model-capabilities-installed.test.mjs',
      'test/async-page-predicate.test.mjs',
      'test/electron-cleanup-fixture.test.mjs',
      'test/owned-process-fixture.test.mjs',
      'test/regression-process-lifecycle.test.mjs',
      'test/bai-host-probe.test.mjs',
      'test/native-browser-session-fixture.test.mjs',
      'test/native-session-blank-fixture.test.mjs',
      'test/skill-market-local-sources.test.mjs',
      'test/sidebar-sdk-contract.test.mjs',
      'test/runtime-sdk-cohort.test.mjs',
      'test/runtime-wire-stream.test.mjs',
      'test/runtime-cookie.test.mjs',
      'test/runtime-client-hmr.test.mjs',
      'test/runtime-profile-composition.test.mjs',
      'test/runtime-config-identity.test.mjs',
      'test/runtime-config-editor.test.mjs',
      'test/dock-settings-fixture.test.mjs',
      'test/dock-settings-close.test.mjs',
      'test/dock-settings-save.test.mjs',
      'test/dock-nudge-state.test.mjs',
      'test/control-center.test.mjs',
      'test/extension-ipc.test.mjs',
      'test/free-mode-permission-store.test.mjs',
      'test/free-mode-permission-contract.test.mjs',
      'test/primary-runtime-permission.test.mjs',
      'test/desktop-data-location.test.mjs',
      'test/desktop-data-migration.test.mjs',
      'test/startup-crash-recovery.test.mjs',
      'test/desktop-migration-backup.test.mjs',
      'test/desktop-v41-migration.test.mjs',
      'test/desktop-v42-migration.test.mjs',
      'test/desktop-v53-migration.test.mjs',
      'test/conversation-import/ledger.test.mjs',
      'test/conversation-import/ledger-idempotency-resumption.test.mjs',
      'test/conversation-import/batch-service.test.mjs',
      'test/conversation-import/codex.test.mjs',
      'test/conversation-import/service.test.mjs',
      'test/conversation-import/transcript-search.test.mjs',
      'test/file-organization-undo.test.mjs',
      'test/extensions-renderer-actions.test.mjs',
      'test/panel-layout-menu.test.mjs',
      'test/desktop-ingress.test.mjs',
      'test/runtime-presentation.test.mjs',
      'test/runtime-startup-timing.test.mjs',
      'test/runtime-readiness.test.mjs',
      'test/runtime-shutdown-control.test.mjs',
      'test/runtime-review-device-gate.test.mjs',
      'test/runtime-stream-drain.test.mjs',
      'test/local-lan-gateway.test.mjs',
      'test/window-state.test.mjs',
      'test/window-chrome.test.mjs',
      'test/settings-window.test.mjs',
      'test/modal-reveal.test.mjs',
      'test/star-prompt.test.mjs',
      'test/install-recovery.test.mjs',
      'test/terminal-session.test.mjs',
      'test/terminal-window.test.mjs',
      'test/terminal-renderer.test.mjs',
      'test/windows-background-runner.test.mjs',
      'test/windows-runner-console.test.mjs',
    ],
  },
  ...(SOURCE_ONLY && process.platform === 'win32' ? [{
    name: 'Relocated Conversation Store Startup and Rollback',
    script: 'scripts/verify-data-migration-session-restart.mjs',
    args: [],
    durationHint: 180,
  }] : []),
]

const PACKAGED_SUITES = [
  {
    name: 'PDF Attachment Excerpts in Sent Chat Turns',
    script: 'scripts/verify-scanned-pdf.mjs',
    args: ['--pdf-attachment-only'],
  },
  {
    name: 'Work Mode Workbook Read by Selected Sheet',
    script: 'scripts/verify-scanned-pdf.mjs',
    args: ['--workbook-read-only'],
  },
  ...(process.platform === 'win32' ? [{
    name: 'Packaged Browser: Normal Main, Verified Browser Component, Visible DOM and Cookie Isolation',
    script: 'scripts/verify-packaged-release-browser.mjs',
    args: [],
  }] : []),
  {
    name: 'Real Plugin-owned Configuration, Detail Click and Persisted Options',
    script: 'scripts/verify-plugin-options.mjs',
    args: [],
  },
  ...(process.platform === 'win32' ? [{
    name: 'Compiled NSIS Upgrade & Rollback Lifecycle',
    script: 'scripts/verify-installer-lifecycle.mjs',
    args: [],
  }, {
    name: 'Compiled NSIS Community Identity Migration',
    script: 'scripts/verify-installer-identity-migration.mjs',
    args: [],
  }] : []),
  {
    name: 'Embedded Terminal (ConPTY / xterm)',
    script: 'scripts/verify-terminal.mjs',
    args: [],
  },
  {
    name: 'Packaged SSH Terminal & Relaunch Persistence',
    script: 'scripts/verify-packaged-ssh.mjs',
    args: [],
  },
  {
    name: 'Packaged Direct-Start Matrix',
    script: 'scripts/verify-packaged-direct-start-matrix.mjs',
    args: [],
  },
  {
    name: 'Packaged Clean Profile Relaunch',
    script: 'scripts/verify-packaged-fresh-second-launch.mjs',
    args: [],
  },
  {
    name: 'Packaged Personalization (Prompt & Memory Cards)',
    script: 'scripts/verify-packaged-personalization.mjs',
    args: ['--verify-memory-expiry', '--verify-growth-shortcut'],
  },
  {
    name: 'Packaged Model Preferences Card',
    script: 'scripts/verify-packaged-model-preferences.mjs',
    args: [],
  },
  {
    name: 'Packaged Local LAN Gateway over Authenticated Pipe',
    script: 'scripts/verify-packaged-local-lan-gateway.mjs',
    args: [],
  },
  {
    name: 'Packaged Image Drop Reliability & Memory',
    script: 'scripts/verify-packaged-image-drop.mjs',
    args: [],
  },
  {
    name: 'Packaged Session Message & Agent Tool Work',
    script: 'scripts/verify-packaged-agent-work.mjs',
    args: [],
  },
  {
    name: 'Workspace Relocation Compatibility & Rollback',
    script: 'scripts/verify-workspace-relocation.mjs',
    args: [],
  },
  ...(!SOURCE_ONLY ? [{
    name: 'Skin Center Live Apply & Relaunch Persistence',
    script: 'scripts/verify-skin-center.mjs',
    args: [],
  }] : []),
  {
    name: 'Packaged Cleared Profile Rebuild',
    script: 'scripts/verify-packaged-profile-reset.mjs',
    args: [],
  },
  {
    name: 'Packaged Update Shutdown Receipt',
    script: 'scripts/verify-update-shutdown.mjs',
    args: [],
  },
]

function runSuite(suite) {
  return new Promise((resolveRun, reject) => {
    let output = ''
    const startTime = Date.now()
    console.log(`\n============================================================`)
    console.log(` [RUNNING E2E] ${suite.name}`)
    console.log(` Command: node ${suite.script} ${suite.args.join(' ')}`)
    console.log(`============================================================`)

    const nodeArgs = suite.script === '--test'
      ? ['--test', '--test-concurrency=2', ...suite.args]
      : [suite.script, ...suite.args]

    const child = spawn(process.execPath, nodeArgs, {
      cwd: APP_DIR,
      env: {
        ...process.env,
        // Ensure child processes inherit packaged executable if defined
        DSH_DESKTOP_E2E_EXECUTABLE: process.env.DSH_DESKTOP_E2E_EXECUTABLE,
        ...(suite.script === 'scripts/verify-settings-readiness.mjs' && process.env.DSH_SETTINGS_READINESS_TRACE === '1'
          ? { DEBUG: 'pw:browser,pw:protocol' } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    for (const [stream, destination] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
      stream.on('data', chunk => {
        output = (output + chunk.toString()).slice(-128_000)
        destination.write(chunk)
      })
    }

    child.on('error', (err) => reject(err))
    child.on('close', (code, signal) => {
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1)
      if (code === 0) {
        console.log(`[PASS] ${suite.name} (${elapsed}s)`)
        resolveRun({
          name: suite.name,
          script: suite.script,
          args: suite.args,
          status: 'passed',
          durationSeconds: Number(elapsed),
        })
      } else {
        const issue = acceptedReleaseIssue({ version: VERSION, enabled: ACCEPT_KNOWN_DPI,
          streamTimingApproved: ACCEPT_STREAM_TIMING, initialShutdownApproved: ACCEPT_INITIAL_RUNTIME_STOP,
          platform: process.platform, script: suite.script, code, signal, output })
        if (issue) {
          acceptedIssues.push(issue)
          console.warn(`[ACCEPTED KNOWN ISSUE] ${issue}: test failed with the recorded, explicitly approved exception for ${VERSION}.`)
          resolveRun({
            name: suite.name,
            script: suite.script,
            args: suite.args,
            status: 'accepted-known-issue',
            durationSeconds: Number(elapsed),
            issue,
          })
          return
        }
        const reason = signal ? `signal ${signal}` : `exit code ${code}`
        const error = new Error(`[FAIL] ${suite.name} failed with ${reason} (${elapsed}s)`)
        error.suiteResult = {
          name: suite.name,
          script: suite.script,
          args: suite.args,
          status: 'failed',
          durationSeconds: Number(elapsed),
          reason,
        }
        reject(error)
      }
    })
  })
}

function repositoryCommit() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: resolve(APP_DIR, '../..'),
      encoding: 'utf8',
      windowsHide: true,
    }).trim()
  } catch {
    return 'unavailable'
  }
}

function releaseArtifactEvidence() {
  if (SOURCE_ONLY) return undefined
  const manifestPath = resolve(APP_DIR, 'dist', 'release-manifest.json')
  if (!existsSync(manifestPath)) return undefined
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const installer = manifest.files?.find((entry) => entry.file?.endsWith('.exe'))
  if (!installer) return undefined
  return {
    releaseManifest: relative(APP_DIR, manifestPath).replaceAll('\\', '/'),
    installer: {
      file: installer.file,
      size: installer.size,
      sha256: installer.sha256,
      signature: installer.signature,
    },
  }
}

async function runSuiteWithRetries(suite) {
  let previousFailure
  for (let attempt = 0; attempt <= RETRY_FLAKY; attempt++) {
    try {
      const result = await runSuite(suite)
      if (attempt > 0) {
        flakySuites.push(suite.name)
        console.warn(`[FLAKY-PASS] ${suite.name} passed on attempt ${attempt + 1}/${RETRY_FLAKY + 1}.`)
        return {
          ...result,
          status: 'flaky',
          attempts: attempt + 1,
          previousFailure,
        }
      }
      return result
    } catch (error) {
      previousFailure = error instanceof Error ? error.message : String(error)
      if (attempt < RETRY_FLAKY) {
        console.warn(`[RETRY ${attempt + 1}/${RETRY_FLAKY}] ${suite.name} failed; retrying after 1.5s...`)
        await new Promise((r) => setTimeout(r, 1500))
        continue
      }
      throw error
    }
  }
}

function writeReceipt({
  startedAt,
  finishedAt,
  status,
  suites,
  totalSuites = IS_FULL ? CORE_SUITES.length + PACKAGED_SUITES.length : CORE_SUITES.length,
  failure,
  terminal = true,
}) {
  if (!RECEIPT_PATH) return
  const executable = process.env.DSH_DESKTOP_E2E_EXECUTABLE
    ? relative(APP_DIR, resolve(process.env.DSH_DESKTOP_E2E_EXECUTABLE)).replaceAll('\\', '/')
    : undefined
  const activeShard = typeof SHARD !== 'undefined' ? SHARD : null
  const activeFlaky = typeof flakySuites !== 'undefined' ? flakySuites : []
  const receipt = {
    schemaVersion: 1,
    kind: 'desktop-regression-e2e',
    version: VERSION,
    mode: IS_FULL ? 'full-release' : (SOURCE_ONLY ? 'source-core' : 'core'),
    skinMatrix: SKIN_REGRESSION.mode,
    ...(activeShard ? { shard: activeShard } : {}),
    sourceCommit: repositoryCommit(),
    startedAt: new Date(startedAt).toISOString(),
    updatedAt: new Date(finishedAt).toISOString(),
    ...(terminal ? { finishedAt: new Date(finishedAt).toISOString() } : {}),
    durationSeconds: Number(((finishedAt - startedAt) / 1000).toFixed(1)),
    status,
    acceptedIssues: [...acceptedIssues],
    flakySuites: [...activeFlaky],
    executable,
    ...releaseArtifactEvidence(),
    suites,
    totalSuites,
    completedSuites: suites.length,
    completed: terminal && suites.length === totalSuites,
    ...(failure ? { failure } : {}),
  }
  mkdirSync(dirname(RECEIPT_PATH), { recursive: true })
  const temporary = `${RECEIPT_PATH}.tmp-${process.pid}`
  writeFileSync(temporary, `${JSON.stringify(receipt, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
  try {
    renameSync(temporary, RECEIPT_PATH)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
  console.log(`Acceptance evidence: ${RECEIPT_PATH}`)
}

async function main() {
  if (!process.env.DSH_DESKTOP_E2E_EXECUTABLE) {
    await verifyWorkspaceOrigins()
    const restored = await prepareSourceSkins()
    console.log(`Verified source Skin Center assets: restored ${restored.length} offline skins`)
  }
  const activeShard = typeof SHARD !== 'undefined' ? SHARD : null
  const retryFlaky = typeof RETRY_FLAKY !== 'undefined' ? RETRY_FLAKY : 0
  const activeFlaky = typeof flakySuites !== 'undefined' ? flakySuites : []
  const allSuites = IS_FULL
    ? [...CORE_SUITES, ...PACKAGED_SUITES]
    : CORE_SUITES
  const suitesToRun = typeof selectShardSuites === 'function'
    ? selectShardSuites(allSuites, activeShard)
    : allSuites
  const shardSuffix = activeShard ? `, shard ${activeShard.index}/${activeShard.total}` : ''
  const retrySuffix = retryFlaky > 0 ? `, retry-flaky=${retryFlaky}` : ''

  console.log(`Starting Desktop Regression E2E Gate (${IS_FULL ? 'FULL RELEASE' : 'CORE PR'} mode${shardSuffix}${retrySuffix}, ${suitesToRun.length}/${allSuites.length} suites, ${SKIN_REGRESSION.mode} skin matrix)...`)
  const totalStart = Date.now()
  const suiteResults = []
  const failures = []

  for (let i = 0; i < suitesToRun.length; i++) {
    const selected = suitesToRun[i]
    const skinArgs = skinRegressionSuiteArgs(selected.script, SKIN_REGRESSION)
    const suite = skinArgs.length ? { ...selected, args: [...selected.args, ...skinArgs] } : selected
    const suiteStartedAt = Date.now()
    console.log(`\nProgress: [${i + 1}/${suitesToRun.length}] ${suite.name}`)
    try {
      const result = retryFlaky > 0 ? await runSuiteWithRetries(suite) : await runSuite(suite)
      suiteResults.push(result)
      writeReceipt({
        startedAt: totalStart,
        finishedAt: Date.now(),
        status: failures.length ? 'failed' : 'running',
        suites: suiteResults,
        totalSuites: suitesToRun.length,
        terminal: false,
        ...(failures.length ? { failure: failures.join('\n') } : {}),
      })
      if (i + 1 < suitesToRun.length) {
        await new Promise((r) => setTimeout(r, 1200))
      }
    } catch (err) {
      suiteResults.push(err?.suiteResult ?? {
        name: suite.name,
        script: suite.script,
        args: suite.args,
        status: 'failed',
        durationSeconds: Number(((Date.now() - suiteStartedAt) / 1000).toFixed(1)),
        reason: err instanceof Error ? err.message : String(err),
      })
      failures.push(err instanceof Error ? err.message : String(err))
      writeReceipt({
        startedAt: totalStart,
        finishedAt: Date.now(),
        status: 'failed',
        suites: suiteResults,
        totalSuites: suitesToRun.length,
        failure: failures.join('\n'),
        terminal: !COLLECT_FAILURES,
      })
      console.error(`\n------------------------------------------------------------`)
      console.error(` [REGRESSION E2E FAILURE] Regression gate blocked release/merge!`)
      console.error(` ${err.message}`)
      console.error(`------------------------------------------------------------`)
      if (!COLLECT_FAILURES) process.exit(1)
    }
  }

  const totalElapsed = ((Date.now() - totalStart) / 1000).toFixed(1)
  if (failures.length) {
    writeReceipt({
      startedAt: totalStart,
      finishedAt: Date.now(),
      status: 'failed',
      suites: suiteResults,
      totalSuites: suitesToRun.length,
      failure: failures.join('\n'),
    })
    console.error(` [FAILED] Unified Desktop Regression Gate (${failures.length}/${suitesToRun.length} suites failed, ${totalElapsed}s)`)
    process.exitCode = 1
    return
  }
  writeReceipt({
    startedAt: totalStart,
    finishedAt: Date.now(),
    status: acceptedIssues.length ? 'accepted-known-issue' : 'passed',
    suites: suiteResults,
    totalSuites: suitesToRun.length,
  })
  console.log(`\n============================================================`)
  console.log(` [${acceptedIssues.length ? 'COMPLETED WITH ACCEPTED KNOWN ISSUE' : 'ALL PASSED'}] Unified Desktop Regression Gate (${suitesToRun.length} suites, ${totalElapsed}s)`)
  if (acceptedIssues.length) console.log(` Accepted issues: ${acceptedIssues.join(', ')}`)
  if (activeFlaky.length) console.log(` Flaky (passed on retry): ${activeFlaky.join(', ')}`)
  console.log(`============================================================`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
