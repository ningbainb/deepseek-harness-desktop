# Desktop 2.5 DSH coupling audit

Authoritative Desktop version: 9.1.0.

Stable DSH package version: 0.4.0-rc.2.

Lockfile SHA-256: `99922d461514af5e690525fff23a44b5cfc1b423d0903a3fa51cd68a4b7d5ed4`.

Capability discovery is compatibility evidence only. Renderer surface identity, channel allowlists, and argument validation remain the authorization boundary.

Each row records the number of matching occurrences in one file. Run the audit with --locations to locate the current occurrences.

## Classification summary

| Classification | Count |
| --- | ---: |
| public-stable | 503 |
| public-experimental | 236 |
| compatibility-patch | 148 |
| private-high-risk | 1 |

## Direct imports, dynamic imports, and requires

| File | Count | Kind | Specifier | Type-only | Classification | Controlled |
| --- | ---: | --- | --- | --- | --- | --- |
| apps/dsh-desktop/scripts/conversation-history-fixture.mjs | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| apps/dsh-desktop/scripts/verify-sidebar-installed-profile.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/scripts/verify-sidebar-package-pipeline.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/scripts/verify-window-chrome.mjs | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| apps/dsh-desktop/scripts/verify-window-chrome.mjs | 1 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| apps/dsh-desktop/scripts/verify-workspace-relocation.mjs | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| apps/dsh-desktop/scripts/verify-workspace-relocation.mjs | 1 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| apps/dsh-desktop/src/atomic-write-adapter.mjs | 1 | static-import | @deepseek-ai/dsh-atomic-write | no | public-stable | yes |
| apps/dsh-desktop/src/runtime-client-hmr.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | yes |
| apps/dsh-desktop/src/runtime-community-index.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/src/runtime-config-editor.mjs | 1 | static-import | @deepseek-ai/dsh-config-editor | no | public-stable | no |
| apps/dsh-desktop/src/runtime-config-identity.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/src/runtime-launcher.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/src/runtime-launcher.mjs | 1 | static-import | @deepseek-ai/dsh-cmdline | no | public-stable | no |
| apps/dsh-desktop/src/runtime-launcher.mjs | 1 | static-import | @deepseek-ai/dsh-http-proxy | no | public-stable | no |
| apps/dsh-desktop/src/runtime-launcher.mjs | 1 | static-import | @deepseek-ai/dsh-launch-environment | no | public-stable | no |
| apps/dsh-desktop/src/runtime-legacy-settings.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/src/runtime-legacy-settings.mjs | 1 | static-import | @deepseek-ai/dsh-llm-deepseek | no | public-stable | no |
| apps/dsh-desktop/src/runtime-legacy-settings.mjs | 1 | static-import | @deepseek-ai/dsh-settings | no | public-stable | no |
| apps/dsh-desktop/src/runtime-market-team-compat.mjs | 1 | static-import | @deepseek-ai/dsh-agent | no | public-stable | yes |
| apps/dsh-desktop/src/runtime-market-team-compat.mjs | 1 | static-import | @deepseek-ai/dsh-system-prompt | no | public-stable | yes |
| apps/dsh-desktop/src/runtime-remote-web-patches.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | yes |
| apps/dsh-desktop/src/runtime-subagent-list-compat.mjs | 1 | static-import | @deepseek-ai/dsh-scope | no | public-stable | yes |
| apps/dsh-desktop/src/runtime-wire-stream.mjs | 1 | static-import | @deepseek-ai/dsh-client-connection | no | public-stable | yes |
| apps/dsh-desktop/src/skill-market-sdk-adapter.mjs | 1 | static-export | @deepseek-ai/dsh-app-boot | no | public-stable | yes |
| apps/dsh-desktop/src/skill-market-sdk-adapter.mjs | 1 | static-export | @deepseek-ai/dsh-home-paths | no | public-stable | yes |
| apps/dsh-desktop/test/conversation-import/session-bridge-transaction.test.mjs | 1 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| apps/dsh-desktop/test/conversation-import/transcript-protocol-events.test.mjs | 1 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 1 | static-import | @deepseek-ai/dsh-scope | no | public-stable | no |
| apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 1 | static-import | @deepseek-ai/dsh-session-projection | no | public-stable | no |
| apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 1 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| apps/dsh-desktop/test/fixtures/runtime-carrier-probe.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | yes |
| apps/dsh-desktop/test/fixtures/session-sdk-adapter.mjs | 1 | static-export | @deepseek-ai/dsh-session-data-persisted | no | public-stable | yes |
| apps/dsh-desktop/test/fixtures/verify-legacy-user-snapshot.mjs | 1 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| apps/dsh-desktop/test/manual-compaction.test.mjs | 1 | static-import | @deepseek-ai/dsh-command-compact | no | public-stable | no |
| apps/dsh-desktop/test/manual-compaction.test.mjs | 1 | static-import | @deepseek-ai/dsh-compaction | no | public-stable | no |
| apps/dsh-desktop/test/manual-compaction.test.mjs | 1 | static-import | @deepseek-ai/dsh-compaction-basic | no | public-stable | no |
| apps/dsh-desktop/test/manual-compaction.test.mjs | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| apps/dsh-desktop/test/manual-compaction.test.mjs | 1 | static-import | @deepseek-ai/dsh-session-projection | no | public-stable | no |
| apps/dsh-desktop/test/manual-compaction.test.mjs | 1 | static-import | @deepseek-ai/dsh-token-meter | no | public-stable | no |
| apps/dsh-desktop/test/runtime-agent-team-migration.test.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/runtime-client-hmr.test.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/runtime-community-index.test.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/runtime-computer-use-patches.test.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/runtime-config-editor.test.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/runtime-legacy-settings.test.mjs | 2 | dynamic-import | @deepseek-ai/dsh-llm-deepseek | no | public-stable | no |
| apps/dsh-desktop/test/runtime-legacy-settings.test.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/runtime-permission-presets.test.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/runtime-profile-composition.test.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/runtime-profile-recovery-order.test.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/sidebar-runtime-compatibility.test.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/skill-market-side-effects.test.mjs | 1 | dynamic-import | @deepseek-ai/dsh-session-projection | no | public-stable | no |
| packages/dsh-agent-inbox/src/client/Panel.tsx | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-agent-inbox/src/client/Panel.tsx | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-agent-inbox/src/client/Panel.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-agent-inbox/src/client/Panel.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-sidebar/client | yes | public-experimental | no |
| packages/dsh-agent-inbox/src/client/Panel.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-agent-inbox/src/client/Panel.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-workspace/client | yes | public-experimental | no |
| packages/dsh-agent-inbox/src/client/Panel.tsx | 1 | static-import | @deepseek-ai/dsh-session/types | yes | public-stable | no |
| packages/dsh-agent-inbox/src/host/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-session | yes | public-stable | yes |
| packages/dsh-agent-inbox/src/host/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-session/types | no | public-stable | yes |
| packages/dsh-agent-inbox/src/host/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-user-approval | no | public-stable | yes |
| packages/dsh-agent-inbox/src/host/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-user-approval/types | yes | public-stable | yes |
| packages/dsh-agent-inbox/src/index.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-agent-inbox/src/index.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-agent-inbox/src/index.ts | 1 | static-import | @deepseek-ai/dsh-user-approval | yes | public-stable | no |
| packages/dsh-agent-inbox/src/index.ts | 1 | static-import | @deepseek-ai/dsh-user-approval/types | yes | public-stable | no |
| packages/dsh-agent-inbox/src/index.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-agent-inbox/tests/inbox.spec.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-aionui-panel/src/client/ScreenshotButton.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-aionui-panel/src/client/current-session.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/current-session.ts | 1 | static-import | @deepseek-ai/dsh-session/types | yes | public-stable | no |
| packages/dsh-aionui-panel/src/client/desktop-screenshot.ts | 1 | static-import | @deepseek-ai/dsh-session/types | yes | public-stable | no |
| packages/dsh-aionui-panel/src/client/drag/DragFileInlay.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/drag/DragFileInlay.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-aionui-panel/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-sidebar-right/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-aionui-panel/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-session/types | yes | public-stable | no |
| packages/dsh-aionui-panel/src/client/native-browser.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-sidebar-right/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/native-browser.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-aionui-panel/src/client/native-panels.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-sidebar-right/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/native-panels.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-aionui-panel/src/client/native-preview.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-sidebar-right/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/session-selection.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/session-selection.ts | 1 | static-import | @deepseek-ai/dsh-session/types | yes | public-stable | no |
| packages/dsh-aionui-panel/src/host/gate.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-aionui-panel/src/host/git-service.ts | 2 | static-import | @deepseek-ai/dsh-subprocess | yes | public-stable | no |
| packages/dsh-aionui-panel/src/host/routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-aionui-panel/src/index.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-aionui-panel/src/index.ts | 1 | static-import | @deepseek-ai/dsh-subprocess | yes | public-stable | no |
| packages/dsh-aionui-panel/src/index.ts | 1 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | no |
| packages/dsh-aionui-panel/src/index.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-aionui-panel/tests/desktop-screenshot.spec.ts | 1 | static-import | @deepseek-ai/dsh-session/types | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/ArtifactCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-chat-artifacts/src/client/ArtifactCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/ArtifactFenceEnhancer.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/ArtifactFenceEnhancer.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/ArtifactFullscreenModal.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-chat-artifacts/src/client/ArtifactFullscreenModal.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/ArtifactLiveNode.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/ArtifactLiveNode.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/ArtifactLiveNode.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/ArtifactToolRow.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/ArtifactToolRow.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-chat-artifacts/src/client/ArtifactToolRow.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/ArtifactToolRow.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-tool/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/ArtifactTurnTail.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/ArtifactTurnTail.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/FileOrganizationUndoCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/McpAppFrame.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/UtilityAttachmentCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/artifact-transcript.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-tool/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | yes |
| packages/dsh-chat-artifacts/src/client/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | yes |
| packages/dsh-chat-artifacts/src/client/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | yes |
| packages/dsh-chat-artifacts/src/client/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-session/types | yes | public-stable | yes |
| packages/dsh-chat-artifacts/src/core/artifact-index.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/core/artifact-index.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/core/artifact-index.ts | 1 | static-import | @deepseek-ai/dsh-session-projection | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/host/diagram-runtime.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/host/file-organizer-routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/host/mcp-app-bridge.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/host/mcp-app-bridge.ts | 1 | static-import | @deepseek-ai/dsh-user-approval | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/host/mcp-app-routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/host/mcp-app-servers.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/host/mcp-app-servers.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/host/office-tools.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-chat-artifacts/src/host/private-app-sdk.ts | 1 | static-export | @deepseek-ai/dsh-host-webserver | yes | public-stable | yes |
| packages/dsh-chat-artifacts/src/host/private-app-sdk.ts | 1 | static-export | @deepseek-ai/dsh-tools | no | public-stable | yes |
| packages/dsh-chat-artifacts/src/host/utility-download-route.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/host/utility-download-route.ts | 1 | static-import | @deepseek-ai/dsh-session-projection | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/index.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/index.ts | 1 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/index.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-chat-artifacts/src/index.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-chat-artifacts/tests/file-organization-undo.spec.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/tests/file-organization-undo.spec.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-chat-artifacts/tests/mcp-app-host.spec.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-chat-artifacts/tests/tool-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-session-projection | no | public-stable | yes |
| packages/dsh-chat-artifacts/tests/tool-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-system-prompt | no | public-stable | yes |
| packages/dsh-chat-artifacts/tests/tool-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-tool-registry-native | no | public-stable | yes |
| packages/dsh-chat-artifacts/tests/tool-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-tools | no | public-stable | yes |
| packages/dsh-chat-artifacts/tests/tool.spec.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | no |
| packages/dsh-chat-artifacts/tests/tool.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-chat-artifacts/tests/tool.spec.ts | 1 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| packages/dsh-checkpoints/src/client/CheckpointDialog.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-checkpoints/src/client/CheckpointTurnTail.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-checkpoints/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-checkpoints/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | no |
| packages/dsh-checkpoints/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-checkpoints/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-checkpoints/src/core/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-atomic-write | no | public-stable | yes |
| packages/dsh-checkpoints/src/host/routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-checkpoints/src/host/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-home-paths | no | public-stable | yes |
| packages/dsh-checkpoints/src/index.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | no |
| packages/dsh-checkpoints/src/index.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-checkpoints/src/index.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-checkpoints/src/index.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-checkpoints/src/index.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-council/src/client/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | yes |
| packages/dsh-council/src/client/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | yes |
| packages/dsh-council/src/client/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | yes |
| packages/dsh-council/src/client/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | yes |
| packages/dsh-council/src/host/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | yes |
| packages/dsh-council/src/host/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-commands | yes | public-stable | yes |
| packages/dsh-council/src/host/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | yes |
| packages/dsh-data-location/src/client/Panel.tsx | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-data-location/src/client/Panel.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-data-location/src/client/Panel.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-desktop-client-hmr/src/client/bridge.ts | 1 | static-import | @deepseek-ai/dsh-client-modules/client | yes | public-experimental | no |
| packages/dsh-desktop-client-hmr/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-modules/client | yes | public-experimental | no |
| packages/dsh-desktop-client-hmr/src/index.ts | 1 | static-import | @deepseek-ai/dsh-client-connection | yes | public-stable | no |
| packages/dsh-desktop-client-hmr/src/index.ts | 1 | static-import | @deepseek-ai/dsh-client-modules | yes | public-stable | no |
| packages/dsh-desktop-client-hmr/src/index.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-desktop-compat/src/acp/acp-files.ts | 1 | static-import | @deepseek-ai/dsh-atomic-write | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/acp/acp-routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/acp/acp-routes.ts | 1 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/acp/acp-state-store.ts | 1 | static-import | @deepseek-ai/dsh-atomic-write | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/acp/acp-transcript.ts | 1 | static-import | @deepseek-ai/dsh-atomic-write | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/agent-wsl-tool.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/agent-wsl-tool.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/background-scheduler-runner.ts | 1 | static-import | @deepseek-ai/dsh-agent | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/background-scheduler-runner.ts | 1 | static-import | @deepseek-ai/dsh-agent-default-model | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/background-scheduler-runner.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/background-scheduler-runner.ts | 1 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/background-scheduler-runner.ts | 1 | static-import | @deepseek-ai/dsh-session-persistence | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/background-scheduler-runner.ts | 1 | static-import | @deepseek-ai/dsh-session-query | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/background-scheduler-runner.ts | 1 | static-import | @deepseek-ai/dsh-session-title | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/background-scheduler-runner.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/capability-request.ts | 1 | static-import | @deepseek-ai/dsh-scope | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/capability-request.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/connectors/connector-config-store.ts | 1 | static-import | @deepseek-ai/dsh-atomic-write | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/connectors/connector-file-lock.ts | 1 | static-import | @deepseek-ai/dsh-atomic-write | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/connectors/connector-registry-service.ts | 1 | static-import | @deepseek-ai/dsh-atomic-write | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/connectors/connector-routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/connectors/scoped-tencent-docs.ts | 1 | dynamic-import | @deepseek-ai/dsh-mcp-client | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/connectors/scoped-tencent-docs.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/connectors/scoped-tencent-docs.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/connectors/secret-vault.ts | 1 | static-import | @deepseek-ai/dsh-atomic-write | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/context-budget.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/control-tool-approval.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/conversation-import-route.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/conversation-import-route.ts | 1 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/conversation-import-route.ts | 1 | static-import | @deepseek-ai/dsh-session-data | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/conversation-import-route.ts | 1 | static-import | @deepseek-ai/dsh-session-persistence | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/conversation-import-route.ts | 1 | static-import | @deepseek-ai/dsh-session-store | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/conversation-import-route.ts | 1 | static-import | @deepseek-ai/dsh-session-title | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/conversation-import-route.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/conversation-tool-registry.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/conversation-tool-registry.ts | 1 | static-import | @deepseek-ai/dsh-scope | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/conversation-tool-registry.ts | 1 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/conversation-tool-registry.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/conversation-tool-registry.ts | 1 | static-import | @deepseek-ai/dsh-tools/pipeline | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/efficiency-route.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/encrypted-sync-scope.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/encrypted-sync-scope.ts | 1 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/encrypted-sync-scope.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/folder-watch-tool.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/folder-watch-tool.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/immediate-sdk-file-lock.ts | 1 | static-import | @deepseek-ai/dsh-atomic-write | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/index.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/index.ts | 1 | static-import | @deepseek-ai/dsh-agent-default-model | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/index.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/index.ts | 1 | static-import | @deepseek-ai/dsh-session-persistence | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/index.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/index.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/mcp-sync/authorization.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/mcp-sync/conversation-settings.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/mcp-sync/tool.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/model-capabilities.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/model-retry-guard.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/model-retry-guard.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-play-store.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-play-store.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-play-store.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-registry.ts | 1 | static-export | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-registry.ts | 1 | static-export | @deepseek-ai/dsh-tools/pipeline | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-registry.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-registry.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-registry.ts | 1 | static-import | @deepseek-ai/dsh-tools/pipeline | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-replay.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-replay.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-replay.ts | 1 | static-import | @deepseek-ai/dsh-tools/pipeline | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-targets.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-tool.ts | 1 | static-import | @deepseek-ai/dsh-llm/types | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-tool.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-verification.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-visual.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-visual.ts | 1 | static-import | @deepseek-ai/dsh-llm/types | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-visual.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/personal-routines.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/recovery.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/recovery.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/recovery.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/recovery.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/relay-diagnostics.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/routine-model-budget.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/routine-model-budget.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/routine-tool-boundary.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-checkpoint-recovery.ts | 1 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-checkpoint-recovery.ts | 1 | static-import | @deepseek-ai/dsh-session-data | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-checkpoint-recovery.ts | 1 | static-import | @deepseek-ai/dsh-session-persistence | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-checkpoint-recovery.ts | 1 | static-import | @deepseek-ai/dsh-session-projection | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-checkpoint-recovery.ts | 1 | static-import | @deepseek-ai/dsh-session-projection-cache | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-checkpoint-recovery.ts | 1 | static-import | @deepseek-ai/dsh-session-query/types | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-checkpoint-recovery.ts | 1 | static-import | @deepseek-ai/dsh-session-store | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-recovery.ts | 1 | static-import | @deepseek-ai/dsh-session-format-catalog | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-recovery.ts | 1 | static-import | @deepseek-ai/dsh-session-persistence | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-title-checkpoint.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-title-checkpoint.ts | 1 | static-import | @deepseek-ai/dsh-session-projection-cache | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-title-checkpoint.ts | 1 | static-import | @deepseek-ai/dsh-session-title | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/skill-distillation-source.ts | 1 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/skill-distillation-source.ts | 1 | static-import | @deepseek-ai/dsh-session-query | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/skill-distillation-source.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/skill-evaluation-model.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/skill-release-provider.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/skill-release-provider.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/skill-release-provider.ts | 1 | static-import | @deepseek-ai/dsh-scope | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/skill-release-provider.ts | 1 | static-import | @deepseek-ai/dsh-skill | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/tool-call-normalization.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/tool-call-normalization.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/tool-call-normalization.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/transcript-balance.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/watch-rule-store.ts | 1 | static-import | @deepseek-ai/dsh-atomic-write | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/web-change-watch-tool.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/workflow-compat/context.mjs | 1 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/workflow-triggers.ts | 1 | static-import | @deepseek-ai/dsh-agent | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/workflow-triggers.ts | 1 | static-import | @deepseek-ai/dsh-agent-default-model | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/workflow-triggers.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/workflow-triggers.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/workflow-triggers.ts | 1 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/workflow-triggers.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/workspace-file-open-route.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/workspace-file-open-route.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/tests/background-scheduler-runner.spec.ts | 1 | static-import | @deepseek-ai/dsh-agent | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/background-scheduler-runner.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/capability-request.spec.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/conversation-import-route.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/conversation-import-route.spec.ts | 1 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/conversation-import-route.spec.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/conversation-settings.spec.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/folder-watch-rules.spec.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/legacy-subagent-recovery.spec.ts | 1 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/legacy-subagent-recovery.spec.ts | 1 | static-import | @deepseek-ai/dsh-session-format-catalog | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/mcp-sync.spec.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/session-checkpoint-recovery.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/session-checkpoint-recovery.spec.ts | 1 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/session-sdk-fixture.ts | 1 | static-export | @deepseek-ai/dsh-agent | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/tests/session-sdk-fixture.ts | 1 | static-export | @deepseek-ai/dsh-llm | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/tests/session-sdk-fixture.ts | 1 | static-export | @deepseek-ai/dsh-scope | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/tests/session-sdk-fixture.ts | 1 | static-export | @deepseek-ai/dsh-session | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/tests/session-sdk-fixture.ts | 1 | static-export | @deepseek-ai/dsh-session-projection-cache | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/tests/session-sdk-fixture.ts | 1 | static-export | @deepseek-ai/dsh-session-query | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/tests/session-sdk-fixture.ts | 1 | static-export | @deepseek-ai/dsh-session-title | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/tests/session-sdk-fixture.ts | 1 | static-export | @deepseek-ai/dsh-skill | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/tests/session-sdk-fixture.ts | 1 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/tests/session-sdk-fixture.ts | 1 | static-import | @deepseek-ai/dsh-session-data | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/tests/session-sdk-fixture.ts | 1 | static-import | @deepseek-ai/dsh-session-store | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/tests/tool-call-normalization.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/tool-call-normalization.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/tool-call-normalization.spec.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/web-change-watch-tool.spec.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | no |
| packages/dsh-desktop-pipe-webserver/lib/index.mjs | 1 | static-import | @deepseek-ai/dsh-host-webserver | no | public-stable | yes |
| packages/dsh-desktop-repair/src/index.ts | 1 | static-import | @deepseek-ai/dsh-agent | no | public-stable | yes |
| packages/dsh-desktop-repair/src/index.ts | 1 | static-import | @deepseek-ai/dsh-agent-default-model | yes | public-stable | yes |
| packages/dsh-desktop-repair/src/index.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | yes |
| packages/dsh-desktop-repair/src/index.ts | 1 | static-import | @deepseek-ai/dsh-session | no | public-stable | yes |
| packages/dsh-desktop-repair/src/index.ts | 1 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | yes |
| packages/dsh-desktop-repair/src/index.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | yes |
| packages/dsh-desktop-repair/src/model-runner.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | yes |
| packages/dsh-desktop-repair/src/tools.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | public-stable | yes |
| packages/dsh-doc-ingest/src/client/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | yes |
| packages/dsh-doc-ingest/src/client/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | yes |
| packages/dsh-doc-ingest/src/client/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | yes |
| packages/dsh-doc-ingest/src/client/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | yes |
| packages/dsh-doc-ingest/src/client/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | yes |
| packages/dsh-doc-ingest/src/host/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-host-webserver | yes | public-stable | yes |
| packages/dsh-doc-ingest/src/host/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-tools | yes | public-stable | yes |
| packages/dsh-doc-ingest/src/host/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-attachment | yes | public-stable | yes |
| packages/dsh-doc-ingest/src/host/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | yes |
| packages/dsh-doc-ingest/src/host/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | yes |
| packages/dsh-doc-ingest/src/host/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-working-directory | yes | public-stable | yes |
| packages/dsh-doc-ingest/src/index.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-doc-ingest/src/index.ts | 1 | static-import | @deepseek-ai/dsh-user-approval | yes | public-stable | no |
| packages/dsh-doc-ingest/src/index.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-doc-ingest/tests/registration.spec.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-git-graph/src/client/chips/BranchChip.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-git-graph/src/client/chips/BranchPopover.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-git-graph/src/client/chips/BranchPopover.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-git-graph/src/client/chips/CreateBranchDialog.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-git-graph/src/client/chips/error-copy.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-git-graph/src/client/graph/GraphDialog.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-git-graph/src/client/graph/GraphDialog.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-git-graph/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-connection/client | yes | public-experimental | no |
| packages/dsh-git-graph/src/client/slot-contracts.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | yes |
| packages/dsh-git-graph/src/client/slot-contracts.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | yes |
| packages/dsh-git-graph/src/client/slot-contracts.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | yes |
| packages/dsh-git-graph/src/client/slot-contracts.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | yes |
| packages/dsh-git-graph/src/host/git-service.ts | 2 | static-import | @deepseek-ai/dsh-subprocess | yes | public-stable | no |
| packages/dsh-git-graph/src/host/routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-git-graph/src/index.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-git-graph/src/index.ts | 1 | static-import | @deepseek-ai/dsh-subprocess | yes | public-stable | no |
| packages/dsh-git-graph/src/index.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-git-graph/tests/client.spec.tsx | 1 | static-import | @deepseek-ai/dsh-client-connection/client | yes | public-experimental | no |
| packages/dsh-liangshen/src/index.ts | 1 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | no |
| packages/dsh-liangshen/src/preset-registry.ts | 1 | static-import | @deepseek-ai/dsh-agent-preset-registry | yes | public-stable | no |
| packages/dsh-liangshen/tests/tool-bootstrap.test.ts | 1 | static-import | @deepseek-ai/dsh-system-prompt | no | public-stable | no |
| packages/dsh-live-stats/src/balance-service.ts | 1 | static-import | @deepseek-ai/dsh-credentials | no | public-stable | no |
| packages/dsh-live-stats/src/balance-service.ts | 1 | static-import | @deepseek-ai/dsh-credentials | yes | public-stable | no |
| packages/dsh-live-stats/src/client/LiveStatsSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-store | yes | public-stable | no |
| packages/dsh-live-stats/src/client/LiveStatsSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/LiveStatsSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-live-stats/src/client/TpsLine.tsx | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/TpsLine.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/TpsLine.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-live-stats/src/client/TpsLine.tsx | 1 | static-import | @deepseek-ai/dsh-token-meter/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/balance-selection.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/balance-selection.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-model-selection/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-model-selection/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-token-meter/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/settings-form.ts | 1 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-live-stats/src/client/settings-form.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/estimator.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-live-stats/src/estimator.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-live-stats/src/index.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-live-stats/src/index.ts | 1 | static-import | @deepseek-ai/dsh-session-projection | yes | public-stable | no |
| packages/dsh-live-stats/src/index.ts | 1 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-live-stats/src/projection.ts | 1 | static-export | @deepseek-ai/dsh-token-meter/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/projection.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-live-stats/src/projection.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-live-stats/src/projection.ts | 1 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| packages/dsh-live-stats/src/projection.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-live-stats/src/projection.ts | 1 | static-import | @deepseek-ai/dsh-session-projection | yes | public-stable | no |
| packages/dsh-live-stats/src/projection.ts | 1 | static-import | @deepseek-ai/dsh-session-projection/types | yes | public-stable | no |
| packages/dsh-live-stats/src/projection.ts | 1 | static-import | @deepseek-ai/dsh-token-meter/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-live-stats/tests/estimator.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-live-stats/tests/projection.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-live-stats/tests/projection.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-live-stats/tests/projection.spec.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-live-stats/tests/projection.spec.ts | 1 | static-import | @deepseek-ai/dsh-session-projection | no | public-stable | no |
| packages/dsh-live-stats/tests/routes.spec.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-live-stats/tests/tps-line.spec.tsx | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-llm-antigravity/src/client/AcpChatView.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-llm-antigravity/src/client/AcpChatView.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-llm-antigravity/src/client/AcpComposerControl.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-llm-antigravity/src/client/AcpComposerControl.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-llm-antigravity/src/client/AcpEnginePicker.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-llm-antigravity/src/core/tool-bridge.ts | 1 | static-import | @deepseek-ai/dsh-llm/types | yes | public-stable | no |
| packages/dsh-llm-antigravity/src/core/transport.ts | 1 | static-import | @deepseek-ai/dsh-llm/types | yes | public-stable | no |
| packages/dsh-llm-antigravity/src/index.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-llm-antigravity/src/index.ts | 1 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-llm-antigravity/src/provider.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-llm-antigravity/src/provider.ts | 1 | static-import | @deepseek-ai/dsh-llm/types | yes | public-stable | no |
| packages/dsh-llm-antigravity/tests/provider.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-llm-antigravity/tests/provider.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm/types | yes | public-stable | no |
| packages/dsh-local-search/src/host/routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-local-search/src/host/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-atomic-write | no | public-stable | yes |
| packages/dsh-local-search/src/host/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-home-paths | no | public-stable | yes |
| packages/dsh-local-search/src/host/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-session-title | no | public-stable | yes |
| packages/dsh-local-search/src/host/service.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-local-search/src/host/service.ts | 1 | static-import | @deepseek-ai/dsh-session-query | yes | public-stable | no |
| packages/dsh-local-search/src/host/service.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-local-search/src/host/service.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-local-search/src/host/session-content.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-local-search/src/index.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-local-search/src/index.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-local-search/src/index.ts | 1 | static-import | @deepseek-ai/dsh-session-query | yes | public-stable | no |
| packages/dsh-local-search/src/index.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-local-search/src/index.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-memory/src/client/MemoryActivityPanel.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-memory/src/client/MemorySettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-memory/src/client/MemorySettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-memory/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-memory/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-memory/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-memory/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-memory/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-memory/src/core/query.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-memory/src/core/query.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-memory/src/host/turn-growth-durable-source.ts | 1 | static-import | @deepseek-ai/dsh-session | no | public-stable | yes |
| packages/dsh-memory/src/host/turn-growth-durable-source.ts | 1 | static-import | @deepseek-ai/dsh-session-persistence | yes | public-stable | yes |
| packages/dsh-memory/src/host/turn-growth-durable-source.ts | 1 | static-import | @deepseek-ai/dsh-session-query | yes | public-stable | yes |
| packages/dsh-memory/src/index.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | no |
| packages/dsh-memory/src/index.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-memory/src/index.ts | 1 | static-import | @deepseek-ai/dsh-scope | no | public-stable | no |
| packages/dsh-memory/src/index.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-memory/src/index.ts | 1 | static-import | @deepseek-ai/dsh-session-query | yes | public-stable | no |
| packages/dsh-memory/src/index.ts | 1 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-memory/src/index.ts | 1 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | no |
| packages/dsh-memory/src/index.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-memory/src/index.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-memory/src/routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-memory/src/store.ts | 1 | static-import | @deepseek-ai/dsh-atomic-write | no | public-stable | no |
| packages/dsh-memory/src/store.ts | 1 | static-import | @deepseek-ai/dsh-home-paths | no | public-stable | no |
| packages/dsh-memory/src/tools.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-memory/src/tools.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-memory/src/tools.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-memory/tests/lock-acquisition.spec.ts | 1 | static-import | @deepseek-ai/dsh-atomic-write | no | public-stable | no |
| packages/dsh-memory/tests/tiered-recall.spec.ts | 1 | static-import | @deepseek-ai/dsh-scope | no | public-stable | no |
| packages/dsh-memory/tests/tiered-recall.spec.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-memory/tests/turn-growth-durable-source.spec.ts | 1 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| packages/dsh-memory/tests/turn-suggestion.spec.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-mode-switcher/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-mode-switcher/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-mode-switcher/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-mode-switcher/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-mode-switcher/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-workspace/client | yes | public-experimental | no |
| packages/dsh-mode-switcher/src/client/runtime-adapter.ts | 1 | static-import | @deepseek-ai/dsh-api-remotes/client | yes | public-experimental | no |
| packages/dsh-mode-switcher/src/client/runtime-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-mode-switcher/src/client/runtime-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-workspace/client | yes | public-experimental | no |
| packages/dsh-mode-switcher/src/client/runtime-adapter.ts | 1 | static-import | @deepseek-ai/dsh-session/types | yes | public-stable | no |
| packages/dsh-model-preferences/src/client/BaiModelAccess.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-model-preferences/src/client/ModelPreferencesCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/ModelPreferencesCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-model-preferences/src/client/ModelSelect.tsx | 1 | dynamic-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/ModelSelect.tsx | 1 | static-import | @deepseek-ai/dsh-api-remotes/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/ModelSelect.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-model-selection/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/ModelSelect.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-model-preferences/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-api-remotes/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-commands/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-model-selection/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings-models/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-model-preferences/src/client/model-projection.ts | 1 | static-import | @deepseek-ai/dsh-api-remotes/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/model-projection.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-commands/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/model-projection.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-model-selection/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/model-projection.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/persist-config.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | yes |
| packages/dsh-model-preferences/src/core/config.ts | 1 | static-import | @deepseek-ai/dsh-api-remotes/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/core/model-selection.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/types | yes | public-stable | yes |
| packages/dsh-model-preferences/src/core/model-selection.ts | 1 | static-import | @deepseek-ai/dsh-api-settings-controller/types | yes | public-stable | yes |
| packages/dsh-model-preferences/tests/composer-bai-policy.spec.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-model-selection/client | yes | public-experimental | no |
| packages/dsh-model-preferences/tests/projection.spec.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-model-selection/client | yes | public-experimental | no |
| packages/dsh-particle-theme/src/client/ParticleThemeSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-store | yes | public-stable | no |
| packages/dsh-particle-theme/src/client/ParticleThemeSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-particle-theme/src/client/ParticleThemeSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-particle-theme/src/client/controller.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-particle-theme/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-particle-theme/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-particle-theme/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-particle-theme/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-particle-theme/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-particle-theme/src/client/settings-form.ts | 1 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-particle-theme/src/client/settings-form.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-particle-theme/tests/controller.spec.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-particle-theme/tests/settings-card.spec.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-personal-prompt/src/client/PersonalPromptCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-personal-prompt/src/client/PersonalPromptCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-personal-prompt/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-personal-prompt/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-personal-prompt/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-personal-prompt/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-personal-prompt/src/client/persist-config.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | yes |
| packages/dsh-personal-prompt/src/index.ts | 1 | static-import | @deepseek-ai/dsh-scope | no | public-stable | no |
| packages/dsh-personal-prompt/src/index.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-personal-prompt/src/index.ts | 1 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-personal-prompt/src/index.ts | 1 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | no |
| packages/dsh-personal-prompt/src/index.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-personal-prompt/tests/host-plugin.spec.ts | 1 | static-import | @deepseek-ai/dsh-scope | no | public-stable | no |
| packages/dsh-personal-prompt/tests/official-assembly.spec.ts | 1 | static-import | @deepseek-ai/dsh-scope | no | public-stable | no |
| packages/dsh-personal-prompt/tests/official-assembly.spec.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-personal-prompt/tests/official-assembly.spec.ts | 1 | static-import | @deepseek-ai/dsh-session-projection | no | public-stable | no |
| packages/dsh-personal-prompt/tests/official-assembly.spec.ts | 1 | static-import | @deepseek-ai/dsh-system-prompt | no | public-stable | no |
| packages/dsh-pet/src/client/PetDockEntry.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-pet/src/client/PetSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-store | yes | public-stable | no |
| packages/dsh-pet/src/client/PetSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-pet/src/client/PetSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-pet/src/client/WhalePet.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-pet/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-pet/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-pet/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-pet/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-pet/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-pet/src/client/pet-store.ts | 1 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-pet/src/client/pet-store.ts | 1 | static-import | @deepseek-ai/dsh-client-store | yes | public-stable | no |
| packages/dsh-pet/src/client/settings-form.ts | 1 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-pet/src/client/settings-form.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-pet/src/event-projection.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | no |
| packages/dsh-pet/src/event-projection.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-pet/src/index.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-pet/src/index.ts | 1 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-pet/src/routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-pet/src/service.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | no |
| packages/dsh-pet/src/service.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-pet/tests/service-enabled.spec.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | no |
| packages/dsh-pet/tests/service-enabled.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-pet/tests/service-enabled.spec.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-privacy-shield/src/host/outbound-dlp.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-privacy-shield/src/host/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-agent | yes | public-stable | yes |
| packages/dsh-privacy-shield/src/host/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-api-workspace-files | yes | public-stable | yes |
| packages/dsh-privacy-shield/src/host/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-host-webserver | yes | public-stable | yes |
| packages/dsh-privacy-shield/src/host/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-scope | no | public-stable | yes |
| packages/dsh-privacy-shield/src/host/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | yes |
| packages/dsh-privacy-shield/src/host/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | yes |
| packages/dsh-privacy-shield/src/host/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | yes |
| packages/dsh-privacy-shield/src/host/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | yes |
| packages/dsh-privacy-shield/src/host/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-user-approval | yes | public-stable | yes |
| packages/dsh-privacy-shield/tests/outbound-dlp.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-release-plugin-adapter/src/client/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-client-ui-layout/client | yes | public-experimental | yes |
| packages/dsh-release-plugin-adapter/src/client/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | yes |
| packages/dsh-release-plugin-adapter/src/client/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | yes |
| packages/dsh-release-plugin-adapter/src/client/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-commands/client | yes | public-experimental | yes |
| packages/dsh-release-plugin-adapter/src/client/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | yes |
| packages/dsh-release-plugin-adapter/src/client/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | yes |
| packages/dsh-release-plugin-adapter/src/client/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-session/client | yes | public-experimental | yes |
| packages/dsh-release-plugin-adapter/src/client/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | yes |
| packages/dsh-release-plugin-adapter/src/host/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-client-connection | yes | public-stable | yes |
| packages/dsh-release-plugin-adapter/tests/route.spec.ts | 1 | static-import | @deepseek-ai/dsh-client-connection | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/client/FooterRemoteEntry.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/client/PairFailedNotice.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/client/RemoteEntry.tsx | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/RemoteEntry.tsx | 1 | static-import | @deepseek-ai/dsh-api-workspace-controller/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/RemoteEntry.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-session/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/RemoteEntry.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/client/RemotePanel.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-remote-web-ui/src/client/RemotePanel.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/client/RemoteSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-store | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/client/RemoteSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/RemoteSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/client/UpdateEntry.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-remote-web-ui/src/client/UpdateEntry.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/client/UpdatePanel.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-remote-web-ui/src/client/UpdatePanel.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/client/deep-link.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/deep-link.ts | 2 | static-import | @deepseek-ai/dsh-api-workspace-controller/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/deep-link.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-workspace/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-api-workspace-controller/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-connection/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-sidebar/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-workspace/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/settings-form.ts | 1 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-remote-web-ui/src/client/settings-form.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/slot-contracts.ts | 1 | static-export | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | yes |
| packages/dsh-remote-web-ui/src/client/slot-contracts.ts | 1 | static-export | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | yes |
| packages/dsh-remote-web-ui/src/client/slot-contracts.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | yes |
| packages/dsh-remote-web-ui/src/host-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-api-session-controller/types | yes | public-stable | yes |
| packages/dsh-remote-web-ui/src/host-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-host-webserver | yes | public-stable | yes |
| packages/dsh-remote-web-ui/src/host-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-llm | no | public-stable | yes |
| packages/dsh-remote-web-ui/src/host-sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-session-search | yes | public-stable | yes |
| packages/dsh-remote-web-ui/src/index.ts | 1 | static-import | @deepseek-ai/dsh-api-gateway | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/index.ts | 1 | static-import | @deepseek-ai/dsh-client-connection | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/index.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/index.ts | 1 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/mobile-api-secure.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/mobile-contract.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/types | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/mobile-contract.ts | 1 | static-import | @deepseek-ai/dsh-api-workspace-controller/types | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/mobile-gateway.ts | 1 | static-import | @deepseek-ai/dsh-api-gateway | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/mobile-gateway.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/types | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/mobile-gateway.ts | 1 | static-import | @deepseek-ai/dsh-api-workspace-controller/types | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/mobile-gateway.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-remote-web-ui/src/mobile-routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/mobile/model-selection.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/types | yes | public-stable | yes |
| packages/dsh-remote-web-ui/src/mobile/model-selection.ts | 1 | static-import | @deepseek-ai/dsh-api-settings-controller/types | yes | public-stable | yes |
| packages/dsh-remote-web-ui/src/register-routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/startup.ts | 1 | static-import | @deepseek-ai/dsh-cmdline | no | public-stable | no |
| packages/dsh-remote-web-ui/src/tunnel.ts | 1 | static-import | @deepseek-ai/dsh-home-paths | no | public-stable | no |
| packages/dsh-remote-web-ui/src/update-routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/tests/host-route-ownership.spec.ts | 1 | static-import | @deepseek-ai/dsh-client-connection | no | public-stable | no |
| packages/dsh-remote-web-ui/tests/host-route-ownership.spec.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/tests/mobile-api.spec.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/tests/mobile-gateway-peer.spec.ts | 1 | static-import | @deepseek-ai/dsh-api-gateway | yes | public-stable | no |
| packages/dsh-remote-web-ui/tests/mobile-gateway-peer.spec.ts | 1 | static-import | @deepseek-ai/dsh-client-connection | no | public-stable | no |
| packages/dsh-remote-web-ui/tests/mobile-gateway-projections.spec.ts | 1 | static-import | @deepseek-ai/dsh-api-gateway | yes | public-stable | no |
| packages/dsh-remote-web-ui/tests/mobile-isolation.spec.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/tests/mobile-routes.spec.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/tests/register-routes.spec.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/tests/remote-entry.spec.tsx | 1 | static-import | @deepseek-ai/dsh-api-workspace-controller/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/tests/remote-entry.spec.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/tests/remote-entry.spec.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-remote-web-ui/tests/routes.spec.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-ssh/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-ssh/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-ssh/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-ssh/src/index.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-ssh/src/index.ts | 1 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-ssh/src/index.ts | 1 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | no |
| packages/dsh-ssh/src/index.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-ssh/src/routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-ssh/src/tools.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-ssh/src/tools.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-ssh/tests/tools.test.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-ssh/tests/tools.test.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-task-board/src/client/TaskBoardSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-store | yes | public-stable | no |
| packages/dsh-task-board/src/client/TaskBoardSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-task-board/src/client/TaskBoardSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-task-board/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-task-board/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-task-board/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-task-board/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-task-board/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-session/types | yes | public-stable | no |
| packages/dsh-task-board/src/client/main-session.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-task-board/src/client/main-session.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-session/client | yes | public-experimental | no |
| packages/dsh-task-board/src/client/main-session.ts | 1 | static-import | @deepseek-ai/dsh-session/types | yes | public-stable | no |
| packages/dsh-task-board/src/client/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | yes |
| packages/dsh-task-board/src/client/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-api-workspace-controller/client | yes | public-experimental | yes |
| packages/dsh-task-board/src/client/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-workspace/client | yes | public-experimental | yes |
| packages/dsh-task-board/src/client/settings-form.ts | 1 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-task-board/src/client/settings-form.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-task-board/src/host/routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-task-board/src/host/v3-routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-task-board/src/index.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-task-board/src/index.ts | 1 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-task-board/src/index.ts | 1 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | no |
| packages/dsh-tool-describe-image/src/attach-routes.ts | 1 | static-import | @deepseek-ai/dsh-attachment | yes | public-stable | no |
| packages/dsh-tool-describe-image/src/client/DescribeImageSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-store | yes | public-stable | no |
| packages/dsh-tool-describe-image/src/client/DescribeImageSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-tool-describe-image/src/client/DescribeImageSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-tool-describe-image/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-tool-describe-image/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-tool-describe-image/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-tool-describe-image/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-tool-describe-image/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-tool-describe-image/src/client/settings-form.ts | 1 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-tool-describe-image/src/client/settings-form.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-tool-describe-image/src/config-resolve.ts | 1 | static-import | @deepseek-ai/dsh-credentials | no | public-stable | no |
| packages/dsh-tool-describe-image/src/config-resolve.ts | 1 | static-import | @deepseek-ai/dsh-credentials | yes | public-stable | no |
| packages/dsh-tool-describe-image/src/config-resolve.ts | 1 | static-import | @deepseek-ai/dsh-launch-environment | no | public-stable | no |
| packages/dsh-tool-describe-image/src/index.ts | 1 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-tool-describe-image/src/index.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-tool-describe-image/src/index.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-tool-describe-image/src/model-capability.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | yes |
| packages/dsh-tool-describe-image/src/model-capability.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | yes |
| packages/dsh-tool-describe-image/src/vision-client.ts | 1 | static-import | @deepseek-ai/dsh-attachment | yes | public-stable | no |
| packages/dsh-tool-describe-image/tests/attach-routes.spec.ts | 1 | static-import | @deepseek-ai/dsh-attachment | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/attach-routes.spec.ts | 1 | static-import | @deepseek-ai/dsh-attachment | yes | public-stable | no |
| packages/dsh-tool-describe-image/tests/loader-composition.spec.ts | 1 | static-import | @deepseek-ai/dsh-agent | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/loader-composition.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/settings.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/tool-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-session-projection | no | public-stable | yes |
| packages/dsh-tool-describe-image/tests/tool-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-system-prompt | no | public-stable | yes |
| packages/dsh-tool-describe-image/tests/tool-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-tool-registry-native | no | public-stable | yes |
| packages/dsh-tool-describe-image/tests/tool-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-tools | no | public-stable | yes |
| packages/dsh-tool-describe-image/tests/tool.spec.ts | 1 | static-import | @deepseek-ai/dsh-attachment | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/tool.spec.ts | 1 | static-import | @deepseek-ai/dsh-attachment | yes | public-stable | no |
| packages/dsh-tool-describe-image/tests/tool.spec.ts | 1 | static-import | @deepseek-ai/dsh-credentials | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/tool.spec.ts | 1 | static-import | @deepseek-ai/dsh-credentials | yes | public-stable | no |
| packages/dsh-tool-describe-image/tests/tool.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/vision-cache.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-user-scope/src/index.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | no |
| packages/dsh-user-scope/src/index.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-user-scope/src/index.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-user-scope/src/store.ts | 1 | static-import | @deepseek-ai/dsh-atomic-write | no | public-stable | no |
| packages/dsh-user-scope/src/store.ts | 1 | static-import | @deepseek-ai/dsh-home-paths | no | public-stable | no |
| packages/dsh-user-scope/tests/lifecycle.spec.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | no |
| packages/dsh-user-scope/tests/lifecycle.spec.ts | 1 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| packages/dsh-user-scope/tests/lifecycle.spec.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-utility-kit/src/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-attachment | yes | public-stable | yes |
| packages/dsh-utility-kit/src/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-tools | yes | public-stable | yes |
| packages/dsh-utility-kit/src/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-sandbox-policy | yes | public-stable | yes |
| packages/dsh-utility-kit/src/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | yes |
| packages/dsh-utility-kit/src/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | yes |
| packages/dsh-value-mode/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-value-mode/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-value-mode/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-value-mode/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-value-mode/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-value-mode/src/client/model-catalog.ts | 1 | static-import | @deepseek-ai/dsh-api-remotes/client | yes | public-experimental | no |
| packages/dsh-value-mode/src/client/model-catalog.ts | 1 | static-import | @deepseek-ai/dsh-client-connection/client | yes | public-experimental | no |
| packages/dsh-value-mode/src/client/model-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-api-settings-controller/types | yes | public-stable | yes |
| packages/dsh-value-mode/src/client/settings-write.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-value-mode/src/core/expert.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-value-mode/src/core/expert.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-value-mode/src/core/model-selection.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-value-mode/src/core/routed-call.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-value-mode/src/core/session-controls.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-value-mode/src/core/session-controls.ts | 1 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-value-mode/src/index.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | no |
| packages/dsh-value-mode/src/index.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-value-mode/src/index.ts | 1 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-value-mode/src/index.ts | 1 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | no |
| packages/dsh-value-mode/src/index.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-value-mode/src/preset-registry.ts | 1 | static-import | @deepseek-ai/dsh-agent-preset-registry | yes | public-stable | no |
| packages/dsh-value-mode/src/subagent-budget.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | yes |
| packages/dsh-value-mode/src/subagent-budget.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | yes |
| packages/dsh-value-mode/src/subagent-budget.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | yes |
| packages/dsh-value-mode/tests/routing.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-value-mode/tests/session-controls.spec.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-value-mode/tests/subagent-budget.spec.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | yes |
| packages/dsh-value-mode/tests/subagent-budget.spec.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | yes |
| packages/dsh-value-mode/tests/subagent-budget.spec.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | yes |
| packages/dsh-web-ui-settings/src/bridge.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/bridge.ts | 1 | static-import | @deepseek-ai/dsh-settings | no | public-stable | no |
| packages/dsh-web-ui-settings/src/bridge.ts | 1 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/chatgpt-auth-routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | yes |
| packages/dsh-web-ui-settings/src/chatgpt-auth.ts | 1 | static-import | @deepseek-ai/dsh-authorization | yes | public-stable | yes |
| packages/dsh-web-ui-settings/src/chatgpt-auth.ts | 1 | static-import | @deepseek-ai/dsh-credentials | no | public-stable | yes |
| packages/dsh-web-ui-settings/src/client/CommunityPluginsSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/DockPluginOptions.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/client/DockSettingsPage.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/client/ProjectDialog.tsx | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/ProjectDialog.tsx | 1 | static-import | @deepseek-ai/dsh-api-workspace-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/ProjectDialog.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-workspace/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/RelayOnboardingCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/client/WebUIPluginsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/client/compat-settings-scope.ts | 2 | static-import | @deepseek-ai/dsh-api-remotes/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/compat-settings-scope.ts | 1 | static-import | @deepseek-ai/dsh-client-connection/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/compat-settings-scope.ts | 1 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-web-ui-settings/src/client/compat-settings-scope.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/desktop-extension-dock.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-plugin-market/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/desktop-preset-navigation.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | yes |
| packages/dsh-web-ui-settings/src/client/dock-slot-mirror.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/dock-slot-mirror.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-model-selection/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings-models/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/client/relay-auth-failures.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/relay-error-fallback.tsx | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/relay-send-guard.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/relay-send-guard.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/types | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/client/relay-send-guard.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/remote-access-plugin-row.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/remote-access-plugin-row.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-client-connection/client | yes | public-experimental | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-client-store | yes | public-stable | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-commands/client | yes | public-experimental | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-input-trigger/client | yes | public-experimental | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-directory-picker-browse/client | yes | public-experimental | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-workspace/client | yes | public-experimental | yes |
| packages/dsh-web-ui-settings/src/client/successful-conversations.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/work-mode/OfficeAppsComposerBar.tsx | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/custom-provider-key-sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-credentials | no | public-stable | yes |
| packages/dsh-web-ui-settings/src/custom-provider-key-sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | yes |
| packages/dsh-web-ui-settings/src/index.ts | 1 | static-import | @deepseek-ai/dsh-cmdline | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/index.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/index.ts | 1 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/relay-default-on-ready.ts | 1 | static-import | @deepseek-ai/dsh-cmdline | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/relay-routes.ts | 1 | static-import | @deepseek-ai/dsh-credentials | no | public-stable | no |
| packages/dsh-web-ui-settings/src/relay-routes.ts | 1 | static-import | @deepseek-ai/dsh-credentials | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/relay-routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/relay-routes.ts | 1 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-web-ui-settings/tests/bridge.spec.ts | 1 | static-import | @deepseek-ai/dsh-settings | no | public-stable | no |
| packages/dsh-web-ui-settings/tests/bridge.spec.ts | 1 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-web-ui-settings/tests/community-settings.spec.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/tests/compat-scope.spec.ts | 1 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-web-ui-settings/tests/compat-scope.spec.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/tests/dock-plugin-options.spec.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-web-ui-settings/tests/dock-slot-mirror.spec.tsx | 1 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-web-ui-settings/tests/dock-slot-mirror.spec.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | no | public-stable | no |
| packages/dsh-web-ui-settings/tests/relay-auth-failures.spec.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/tests/relay-error-fallback.spec.tsx | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/tests/relay-routes.spec.ts | 1 | static-import | @deepseek-ai/dsh-credentials | no | public-stable | no |
| packages/dsh-web-ui-settings/tests/relay-routes.spec.ts | 1 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-web-ui-settings/tests/relay-send-guard.spec.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/tests/relay-send-guard.spec.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/tests/settings-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-api-session-controller/src/client/contract/events.ts | no | private-high-risk | yes |
| packages/dsh-web-ui-settings/tests/settings-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-client-store | no | public-stable | yes |
| packages/dsh-web-ui-settings/tests/settings-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-client-ui-slots | no | public-stable | yes |
| packages/dsh-web-ui-settings/tests/successful-conversations.spec.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/nbfast/src/host/tool-registry.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/skins/skin-center/src/client/SkinCenter.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/skins/skin-center/src/client/SkinCenter.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-theme/client | yes | public-experimental | no |
| packages/skins/skin-center/src/client/background.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/skins/skin-center/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/skins/skin-center/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/skins/skin-center/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-theme/client | yes | public-experimental | no |
| packages/skins/skin-center/src/index.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/skins/skin-center/src/index.ts | 1 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/skins/skin-center/src/routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/skins/skin-center/tests/routes.spec.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/skins/ths/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-connection/client | yes | public-experimental | no |
| packages/skins/trading/src/client/index.ts | 1 | static-import | @deepseek-ai/dsh-client-connection/client | yes | public-experimental | no |
| packages/skins/trading/src/client/quotes.ts | 1 | static-import | @deepseek-ai/dsh-client-connection/client | yes | public-experimental | no |
| shared/client/model-selection.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/types | yes | public-stable | yes |
| shared/client/model-selection.ts | 1 | static-import | @deepseek-ai/dsh-api-settings-controller/types | yes | public-stable | yes |
| shared/client/settings/settings-form.ts | 1 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| shared/client/settings/settings-form.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| shared/host/presets/preset-registry.ts | 1 | static-import | @deepseek-ai/dsh-agent-preset-registry | yes | public-stable | yes |
| shared/tests/session-fixture.ts | 1 | static-import | @deepseek-ai/dsh-session | no | public-stable | yes |
| shared/tests/session-fixture.ts | 1 | static-import | @deepseek-ai/dsh-session-data | no | public-stable | yes |
| shared/tests/session-fixture.ts | 1 | static-import | @deepseek-ai/dsh-session-store | no | public-stable | yes |
| shared/tests/settings-form.spec.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |

## Slot, Host service, Profile/Home, Workspace, Session, and Runtime lifecycle seams

| Category | File | Count | Operation or identity |
| --- | --- | ---: | --- |
| host-service | apps/dsh-desktop/scripts/history-host-probe.mjs | 1 | string |
| host-service | apps/dsh-desktop/scripts/release-plugins-host-fixture.mjs | 1 | localhost |
| host-service | apps/dsh-desktop/scripts/sidebar-ledger-diagnostic-fixture.mjs | 1 | buffered |
| host-service | apps/dsh-desktop/scripts/skill-market-probe-fixture.mjs | 1 | exact |
| host-service | apps/dsh-desktop/scripts/skill-market-probe-fixture.mjs | 1 | loader |
| host-service | apps/dsh-desktop/scripts/workspace-state-probe-fixture.mjs | 1 | exact |
| host-service | apps/dsh-desktop/src/runtime-browser-component.mjs | 1 | browser |
| host-service | apps/dsh-desktop/src/runtime-provider.mjs | 1 | host-service.register |
| host-service | apps/dsh-desktop/src/runtime-subagent-list-compat.mjs | 1 | loader |
| host-service | apps/dsh-desktop/test/runtime-provider.test.mjs | 1 | task-board |
| host-service | packages/dsh-agent-inbox/src/client/Panel.tsx | 1 | agent-inbox |
| host-service | packages/dsh-agent-inbox/src/index.ts | 1 | sessions |
| host-service | packages/dsh-aionui-panel/src/client/index.ts | 1 | locale |
| host-service | packages/dsh-aionui-panel/src/index.ts | 1 | subprocess |
| host-service | packages/dsh-chat-artifacts/src/client/index.ts | 1 | sessions |
| host-service | packages/dsh-chat-artifacts/src/index.ts | 1 | object |
| host-service | packages/dsh-checkpoints/src/client/index.ts | 1 | locale |
| host-service | packages/dsh-checkpoints/src/index.ts | 1 | sessions |
| host-service | packages/dsh-council/src/client/index.ts | 1 | conversation.chat.commandview |
| host-service | packages/dsh-council/src/index.ts | 1 | project-relay |
| host-service | packages/dsh-data-location/src/client/Panel.tsx | 1 | data-location |
| host-service | packages/dsh-desktop-client-hmr/src/client/index.ts | 1 | modules |
| host-service | packages/dsh-desktop-client-hmr/src/index.ts | 1 | connection.authentication |
| host-service | packages/dsh-desktop-compat/src/index.ts | 1 | sessions |
| host-service | packages/dsh-doc-ingest/src/client/index.ts | 1 | locale |
| host-service | packages/dsh-git-graph/src/client/index.ts | 1 | workspace-unknown |
| host-service | packages/dsh-git-graph/src/index.ts | 1 | subprocess |
| host-service | packages/dsh-git-graph/src/invariant.ts | 1 | invariants |
| host-service | packages/dsh-im-hub/src/client/index.ts | 1 | im-hub |
| host-service | packages/dsh-liangshen/presets/liangshen/tool-bootstrap.mjs | 1 | tools |
| host-service | packages/dsh-live-stats/src/client/index.ts | 1 | remote |
| host-service | packages/dsh-live-stats/src/index.ts | 1 | live-stats |
| host-service | packages/dsh-live-stats/src/invariant.ts | 1 | invariants |
| host-service | packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 1 | locale |
| host-service | packages/dsh-llm-antigravity/src/index.ts | 1 | stream-json |
| host-service | packages/dsh-memory/src/client/index.ts | 1 | locale |
| host-service | packages/dsh-memory/src/index.ts | 1 | tools |
| host-service | packages/dsh-mode-switcher/src/client/index.ts | 1 | conversation |
| host-service | packages/dsh-model-preferences/src/client/index.ts | 1 | sessions |
| host-service | packages/dsh-model-preferences/src/index.ts | 1 | settings |
| host-service | packages/dsh-particle-theme/src/client/index.ts | 1 | object |
| host-service | packages/dsh-personal-prompt/src/client/index.ts | 1 | locale |
| host-service | packages/dsh-personal-prompt/src/index.ts | 1 | sessions |
| host-service | packages/dsh-pet/src/client/index.ts | 1 | remote |
| host-service | packages/dsh-privacy-shield/src/client/index.ts | 1 | privacy-shield |
| host-service | packages/dsh-release-plugin-adapter/src/client/adapter.tsx | 1 | dsh-dafeiyu-pet |
| host-service | packages/dsh-release-plugin-adapter/src/index.ts | 1 | connection |
| host-service | packages/dsh-remote-web-ui/src/client/index.ts | 1 | workspaces |
| host-service | packages/dsh-remote-web-ui/src/index.ts | 1 | connection |
| host-service | packages/dsh-remote-web-ui/src/invariant.ts | 1 | invariants |
| host-service | packages/dsh-ssh/src/client/index.ts | 1 | locale |
| host-service | packages/dsh-ssh/src/index.ts | 1 | tools |
| host-service | packages/dsh-task-board/src/client/index.ts | 1 | remote |
| host-service | packages/dsh-tool-describe-image/src/client/index.ts | 1 | locale |
| host-service | packages/dsh-tool-describe-image/src/index.ts | 1 | tools |
| host-service | packages/dsh-value-mode/src/client/index.ts | 1 | remote.session |
| host-service | packages/dsh-value-mode/src/index.ts | 1 | llm |
| host-service | packages/dsh-web-ui-settings/src/client/index.ts | 1 | remote |
| host-service | packages/dsh-win-control/src/client/index.ts | 1 | win-control |
| host-service | packages/nbfast/src/client/index.ts | 1 | fast-ops |
| host-service | packages/skins/skin-center/src/client/index.ts | 1 | remote |
| host-service | scripts/evolution-network-effect-fixture.mjs | 1 | fixture-effect.txt |
| profile-home | apps/dsh-desktop/scripts/bai-host-probe.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/capture-all-surfaces.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/capture-qqbot-qr-3.3.0.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/capture-startup.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/diagnose-model-menu-3.3.0-v2.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/diagnose-model-menu-3.3.0-v3.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/diagnose-model-menu-3.3.0-v4.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/diagnose-model-menu-3.3.0.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/diagnose-qqbot-surface-3.3.0-v2.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/diagnose-qqbot-surface-3.3.0.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/diagnose-star-burst-3.3.0.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/direct-start-matrix-runner.mjs | 11 | profileDir |
| profile-home | apps/dsh-desktop/scripts/evolution-roundtrip-fixture.mjs | 3 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/history-host-probe.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/installed-update-download-fixture.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/installed-upgrade-state-fixture.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/measure-packaged-memory.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/measure-profile.mjs | 3 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/measure-profile.mjs | 4 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/measure-session-startup.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/measure-startup-fps.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/packaged-smoke-runner.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/preset-deep-link-runner.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/preset-deep-link-runner.mjs | 5 | profileDir |
| profile-home | apps/dsh-desktop/scripts/release-plugins-host-fixture.mjs | 2 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/sidebar-ledger-diagnostic-fixture.mjs | 2 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/skill-market-probe-fixture.mjs | 2 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-account-skin-chrome.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-agent-wsl-real.mjs | 4 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-background-residency.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-background-tools.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-bai-onboarding.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-beta-usability.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-capability-bridge.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-chat-artifacts.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-context-prompt-customizer.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-control-approval.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-conversation-import-restart.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-conversation-scroll.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-conversation-scroll.mjs | 3 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-conversation-settings-mcp-sync.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-conversation-skills.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-council.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-describe-image-adaptation.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-describe-image-adaptation.mjs | 2 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-directory-picker.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-discovery-surfaces.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-dock-clarity.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-dock-model-catalog.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-dock-settings.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-dock-settings.mjs | 1 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-dsh-host-catalog.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-encrypted-sync.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-evolution-home-migration-interruption.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-gemini-remote-settings.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-history-host-performance.mjs | 2 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-history-host-performance.mjs | 2 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/scripts/verify-history-host-performance.mjs | 2 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/verify-installer-lifecycle.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-large-legacy-history.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-large-legacy-history.mjs | 2 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/verify-legacy-trust-revocation.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-local-search.mjs | 3 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-mcp-apps.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-mouse-history.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-native-plugin-pages.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-native-settings-interactions.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-agent-work.mjs | 2 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-browser-component.mjs | 4 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-image-drop.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-local-lan-gateway.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-model-preferences.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-orphaned-managed-link.mjs | 4 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-personalization.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-release-browser.mjs | 2 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-release-browser.mjs | 1 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-remote-lan.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-ssh.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-particle-theme.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-plugin-options.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-plugin-proxy-routing.mjs | 5 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-preset-export.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-privacy-subprocess.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-privacy-surface.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-privacy-traffic.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-private-apps.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-profile-migration.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-profile-migration.mjs | 11 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-proxy-routing.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-public-update.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-region-screenshot.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-release-installer.mjs | 2 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-release-plugins.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-release-plugins.mjs | 2 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-pipe.mjs | 2 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-pipe.mjs | 2 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-pipe.mjs | 2 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-provider.mjs | 2 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-provider.mjs | 2 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-provider.mjs | 2 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-provider.mjs | 2 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-settings-reload.mjs | 2 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-settings-reload.mjs | 1 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-settings-reload.mjs | 1 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/verify-scanned-pdf.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-selected-balance.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-settings-window.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-sidebar-footer.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-sidebar-installed-profile.mjs | 2 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-sidebar-installed-profile.mjs | 3 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-sidebar-package-pipeline.mjs | 6 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-skill-discovery.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-skill-market.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-skin-caption.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-skin-center.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-star-prompt.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-startup-voyage.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-task-run-feedback.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-terminal.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-update-shutdown.mjs | 2 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-utility-kit.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-value-mode-delegation.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-value-mode-routing.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-whale-island.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-window-chrome.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-workshop-lifecycle.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-workshop-lifecycle.mjs | 1 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-workspace-checkpoints.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-workspace-origins.mjs | 2 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/verify-workspace-relocation.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-workspace-relocation.mjs | 3 | profileDir |
| profile-home | apps/dsh-desktop/scripts/workspace-state-probe-fixture.mjs | 2 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/src/automatic-repair-runner.mjs | 7 | profileDir |
| profile-home | apps/dsh-desktop/src/conversation-import/ledger.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/desktop-data-location.mjs | 3 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/desktop-data-migration.mjs | 3 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 2 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 6 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 16 | profileDir |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 2 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 2 | runtimeHome |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 27 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-compatibility.mjs | 4 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 24 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 86 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/qqbot-profile-patch.mjs | 5 | profileDir |
| profile-home | apps/dsh-desktop/src/legacy-credential-compat.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/legacy-credential-compat.mjs | 1 | DSH_PROFILE |
| profile-home | apps/dsh-desktop/src/plugin-recovery.mjs | 7 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 20 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-files.mjs | 8 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-migration.mjs | 4 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-patch-commit.mjs | 9 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/src/profile.mjs | 40 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/src/profile.mjs | 2 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/src/prompt-customizer-feature.mjs | 6 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-transaction.mjs | 8 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-workspace.mjs | 12 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-browser-component.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/runtime-candidate-policy.mjs | 2 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/runtime-community-display.mjs | 4 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-community-index.mjs | 2 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-controller.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/runtime-controller.mjs | 1 | DSH_PROFILE |
| profile-home | apps/dsh-desktop/src/runtime-graph-validator.mjs | 19 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-integrity-audit.mjs | 2 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-launcher.mjs | 2 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/runtime-launcher.mjs | 2 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-provider.mjs | 5 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-startup-directories.mjs | 4 | profileDir |
| profile-home | apps/dsh-desktop/src/skill-market-activation.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/skill-market-activation.mjs | 1 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/src/skill-market-activation.mjs | 2 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 30 | profileDir |
| profile-home | apps/dsh-desktop/test/agent-team-runtime.test.mjs | 3 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/agent-team-runtime.test.mjs | 4 | profileDir |
| profile-home | apps/dsh-desktop/test/agent-team-runtime.test.mjs | 2 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/automatic-repair-runner.test.mjs | 3 | profileDir |
| profile-home | apps/dsh-desktop/test/background-scheduler-runtime.test.mjs | 3 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/background-scheduler-runtime.test.mjs | 3 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/browser-component-preflight-carrier.test.mjs | 2 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/browser-preflight-installer.test.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/browser-upgrade-preflight.test.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/community-home-migration.test.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 2 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 2 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 5 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/desktop-data-location.test.mjs | 4 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/desktop-data-migration.test.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/desktop-v42-migration.test.mjs | 2 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/desktop-v42-migration.test.mjs | 1 | profileDir |
| profile-home | apps/dsh-desktop/test/desktop-v53-migration.test.mjs | 3 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 70 | profileDir |
| profile-home | apps/dsh-desktop/test/fixtures/context-suite-host.mjs | 5 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/fixtures/direct-start/probe-package/index.mjs | 2 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/fixtures/direct-start/probe-package/index.mjs | 1 | DSH_PROFILE |
| profile-home | apps/dsh-desktop/test/fixtures/plugin-journal-interruption.mjs | 4 | profileDir |
| profile-home | apps/dsh-desktop/test/fixtures/runtime-carrier-probe.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/installer-external-runtime-native.test.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/installer-finish-paths.test.mjs | 3 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/installer-hardening-native.test.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/installer-target-payload.test.mjs | 17 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/isolated-linker-fixtures.test.mjs | 7 | profileDir |
| profile-home | apps/dsh-desktop/test/legacy-credential-compat.test.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/market-team-runtime.test.mjs | 2 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/market-team-runtime.test.mjs | 2 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/migration-runtime-environment.test.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/packaged-direct-start-matrix.test.mjs | 3 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-compatibility.test.mjs | 3 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 91 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 4 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 195 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 2 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 103 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 217 | profileDir |
| profile-home | apps/dsh-desktop/test/preset-service.test.mjs | 2 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/preset-service.test.mjs | 12 | profileDir |
| profile-home | apps/dsh-desktop/test/profile-asar-resolution.test.mjs | 2 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 17 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 11 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 6 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 89 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 155 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 10 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 18 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 4 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 15 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 21 | profileDir |
| profile-home | apps/dsh-desktop/test/remote-profile-composition.test.mjs | 2 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/repair-transaction.test.mjs | 9 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 23 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-candidate-policy.test.mjs | 6 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/runtime-community-index.test.mjs | 6 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-computer-use-patches.test.mjs | 3 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/runtime-config-editor.test.mjs | 8 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-controller.test.mjs | 4 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/runtime-controller.test.mjs | 1 | DSH_PROFILE |
| profile-home | apps/dsh-desktop/test/runtime-frontend-assets.test.mjs | 2 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/runtime-frontend-assets.test.mjs | 2 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/runtime-frontend-assets.test.mjs | 2 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/runtime-graph-validator.test.mjs | 28 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 4 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 10 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 4 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/runtime-integrity-audit.test.mjs | 2 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-legacy-settings.test.mjs | 4 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-permission-presets.test.mjs | 6 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-profile-composition.test.mjs | 2 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/runtime-provider.test.mjs | 5 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-readiness.test.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/runtime-sdk-cohort.test.mjs | 1 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/runtime-settings-reload.test.mjs | 1 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/sdk-contracts.test.mjs | 3 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/session-preservation.test.mjs | 1 | profileDir |
| profile-home | apps/dsh-desktop/test/sidebar-terminal-routing.test.mjs | 2 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 46 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market.test.mjs | 5 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/skin-desktop-adaptation.test.mjs | 2 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/startup-diagnostics.test.mjs | 14 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 54 | profileDir |
| profile-home | apps/dsh-desktop/test/workspace-origins.test.mjs | 2 | resolveRuntimePackages |
| profile-home | packages/dsh-agent-inbox/src/workbench/local-host.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-agent-inbox/src/workbench/local-host.ts | 1 | DSH_PROFILE |
| profile-home | packages/dsh-chat-artifacts/src/host/private-app-store.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-chat-artifacts/src/host/utility-download-route.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-chat-artifacts/src/host/utility-download-route.ts | 1 | DSH_PROFILE |
| profile-home | packages/dsh-data-location/src/client/Panel.tsx | 2 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/acp/acp-agent-manager.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/agent-wsl-permission.ts | 3 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/connectors/connector-registry-service.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/folder-watch-tool.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/folder-watch-tool.ts | 1 | DSH_PROFILE |
| profile-home | packages/dsh-desktop-compat/src/mcp-sync/transaction.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/ningbaiuse-play-store.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/ningbaiuse-play-store.ts | 1 | DSH_PROFILE |
| profile-home | packages/dsh-desktop-compat/src/personal-routines.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/personal-routines.ts | 1 | DSH_PROFILE |
| profile-home | packages/dsh-desktop-compat/src/skin-state.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/skin-state.ts | 1 | DSH_PROFILE |
| profile-home | packages/dsh-desktop-compat/src/skin-state.ts | 7 | profileDir |
| profile-home | packages/dsh-desktop-compat/src/web-change-watch-tool.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/web-change-watch-tool.ts | 1 | DSH_PROFILE |
| profile-home | packages/dsh-desktop-compat/src/workflow-triggers.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/tests/connector-registry.spec.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/tests/evolution-runtime.spec.ts | 4 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/tests/folder-watch-rules.spec.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/tests/folder-watch-rules.spec.ts | 1 | DSH_PROFILE |
| profile-home | packages/dsh-desktop-compat/tests/skin-state.spec.ts | 5 | profileDir |
| profile-home | packages/dsh-desktop-compat/tests/web-change-watch-tool.spec.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/tests/web-change-watch-tool.spec.ts | 1 | DSH_PROFILE |
| profile-home | packages/dsh-desktop-compat/tests/workflow-approval.spec.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-doc-ingest/src/host/document.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-doc-ingest/src/host/media-tools.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-doc-ingest/src/host/parse-cache.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-doc-ingest/src/index.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-doc-ingest/tests/ods-visibility.spec.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-doc-ingest/tests/parse-cache.spec.ts | 2 | DSH_HOME |
| profile-home | packages/dsh-doc-ingest/tests/registration.spec.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-git-graph/src/host/worktree-service.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-git-graph/src/index.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-im-hub/src/host/private-settings-file.ts | 2 | DSH_HOME |
| profile-home | packages/dsh-liangshen/src/dsh-home.ts | 3 | DSH_HOME |
| profile-home | packages/dsh-liangshen/src/index.test.ts | 9 | DSH_HOME |
| profile-home | packages/dsh-liangshen/src/index.ts | 2 | DSH_HOME |
| profile-home | packages/dsh-live-stats/src/ledger-store.ts | 2 | DSH_HOME |
| profile-home | packages/dsh-local-search/tests/embeddings.spec.ts | 1 | DSH_PROFILE |
| profile-home | packages/dsh-memory/src/index.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-pet/src/dsh-home.test.ts | 7 | DSH_HOME |
| profile-home | packages/dsh-pet/src/dsh-home.ts | 3 | DSH_HOME |
| profile-home | packages/dsh-pet/src/persist.ts | 3 | DSH_HOME |
| profile-home | packages/dsh-pet/src/service.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-privacy-shield/src/sensitive-reads.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-release-plugin-adapter/src/host/whale-island.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-remote-web-ui/src/hosts/registry.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-remote-web-ui/src/index.ts | 2 | profileDir |
| profile-home | packages/dsh-remote-web-ui/src/tunnel.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-remote-web-ui/src/update.ts | 4 | profileDir |
| profile-home | packages/dsh-remote-web-ui/src/workbench/local-host.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-remote-web-ui/src/workbench/local-host.ts | 1 | DSH_PROFILE |
| profile-home | packages/dsh-remote-web-ui/tests/tunnel.spec.ts | 2 | DSH_HOME |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 33 | profileDir |
| profile-home | packages/dsh-ssh/src/store.ts | 2 | DSH_HOME |
| profile-home | packages/dsh-ssh/tests/store.test.ts | 2 | DSH_HOME |
| profile-home | packages/dsh-task-board/scripts/dsh-task-board.js | 1 | DSH_HOME |
| profile-home | packages/dsh-task-board/src/index.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-task-board/src/index.ts | 3 | DSH_PROFILE |
| profile-home | packages/dsh-task-board/tests/cli.spec.ts | 2 | DSH_HOME |
| profile-home | packages/dsh-value-mode/src/dsh-home.ts | 3 | DSH_HOME |
| profile-home | packages/dsh-value-mode/src/index.ts | 1 | DSH_PROFILE |
| profile-home | packages/dsh-web-ui-settings/src/client/generated/community.ts | 4 | DSH_HOME |
| profile-home | packages/dsh-win-control/src/host/private-settings-file.ts | 2 | DSH_HOME |
| profile-home | packages/dsh-win-control/src/host/toolchain.ts | 10 | profileDir |
| profile-home | packages/dsh-win-control/src/index.ts | 3 | profileDir |
| profile-home | packages/dsh-win-control/tests/bridge-profile.spec.ts | 1 | DSH_HOME |
| profile-home | packages/dsh-win-control/tests/settings.spec.ts | 2 | DSH_HOME |
| profile-home | packages/dsh-win-control/tests/toolchain.spec.ts | 5 | profileDir |
| profile-home | packages/nbfast/src/host/private-settings-file.ts | 2 | DSH_HOME |
| profile-home | packages/nbfast/tests/settings.spec.ts | 2 | DSH_HOME |
| profile-home | packages/nbfast/tests/tool-registry.spec.ts | 1 | DSH_HOME |
| profile-home | packages/skins/skin-center/src/skin-switch.ts | 3 | DSH_HOME |
| profile-home | packages/skins/skin-center/src/skin-switch.ts | 2 | DSH_PROFILE |
| profile-home | packages/skins/skin-center/src/skin-switch.ts | 4 | profileDir |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 11 | DSH_HOME |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 7 | DSH_PROFILE |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 4 | profileDir |
| profile-home | scripts/audit-dsh-coupling.mjs | 1 | DSH_HOME |
| profile-home | scripts/audit-dsh-coupling.mjs | 1 | DSH_PROFILE |
| profile-home | scripts/audit-dsh-coupling.mjs | 1 | ensureDesktopProfile |
| profile-home | scripts/audit-dsh-coupling.mjs | 1 | profileDir |
| profile-home | scripts/audit-dsh-coupling.mjs | 1 | resolveDshCliPath |
| profile-home | scripts/audit-dsh-coupling.mjs | 1 | resolveRuntimePackages |
| profile-home | scripts/audit-dsh-coupling.mjs | 1 | runtimeHome |
| profile-home | scripts/benchmark-evolution-memory-recall.mjs | 1 | DSH_HOME |
| profile-home | scripts/benchmark-evolution-network-faults.mjs | 2 | ensureDesktopProfile |
| profile-home | scripts/benchmark-evolution-network-faults.mjs | 2 | resolveDshCliPath |
| profile-home | scripts/benchmark-evolution-network-faults.mjs | 2 | resolveRuntimePackages |
| profile-home | scripts/benchmark-evolution-skill-invocation.mjs | 2 | ensureDesktopProfile |
| profile-home | scripts/benchmark-evolution-skill-invocation.mjs | 2 | resolveDshCliPath |
| profile-home | scripts/benchmark-evolution-skill-invocation.mjs | 2 | resolveRuntimePackages |
| profile-home | scripts/dsh-skin.test.mjs | 7 | DSH_HOME |
| profile-home | scripts/ningbainbdsh.test.mjs | 2 | ensureDesktopProfile |
| profile-home | scripts/verify-builtin-plugin-adaptation.mjs | 3 | resolveRuntimePackages |
| profile-home | scripts/verify-relay-stream-stability.mjs | 1 | DSH_HOME |
| profile-home | scripts/verify-relay-stream-stability.mjs | 2 | ensureDesktopProfile |
| profile-home | scripts/verify-relay-stream-stability.mjs | 2 | resolveDshCliPath |
| profile-home | scripts/verify-relay-stream-stability.mjs | 2 | resolveRuntimePackages |
| profile-home | shared/host/dsh-home.ts | 3 | DSH_HOME |
| profile-home | shared/host/private-settings-file.ts | 2 | DSH_HOME |
| profile-home | shared/tests/dsh-home.spec.ts | 4 | DSH_HOME |
| profile-home | shared/workbench/local-host.ts | 1 | DSH_HOME |
| profile-home | shared/workbench/local-host.ts | 1 | DSH_PROFILE |
| runtime-lifecycle | apps/dsh-desktop/scripts/verify-history-host-performance.mjs | 1 | start |
| runtime-lifecycle | apps/dsh-desktop/scripts/verify-runtime-pipe.mjs | 1 | start |
| runtime-lifecycle | apps/dsh-desktop/scripts/verify-runtime-settings-reload.mjs | 1 | restart |
| runtime-lifecycle | apps/dsh-desktop/scripts/verify-runtime-settings-reload.mjs | 1 | start |
| runtime-lifecycle | apps/dsh-desktop/src/electron-app.mjs | 4 | recover |
| runtime-lifecycle | apps/dsh-desktop/src/electron-app.mjs | 3 | start |
| runtime-lifecycle | apps/dsh-desktop/src/electron-app.mjs | 3 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/extension-ipc.mjs | 2 | start |
| runtime-lifecycle | apps/dsh-desktop/src/extension-ipc.mjs | 4 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/menu.mjs | 1 | restart |
| runtime-lifecycle | apps/dsh-desktop/src/plugin-recovery.mjs | 6 | start |
| runtime-lifecycle | apps/dsh-desktop/src/plugin-recovery.mjs | 5 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/repair-runtime-controller.mjs | 1 | start |
| runtime-lifecycle | apps/dsh-desktop/src/repair-runtime-controller.mjs | 1 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/runtime-mutation-coordinator.mjs | 3 | start |
| runtime-lifecycle | apps/dsh-desktop/src/runtime-mutation-coordinator.mjs | 2 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/runtime-provider.mjs | 1 | restart |
| runtime-lifecycle | apps/dsh-desktop/src/runtime-provider.mjs | 2 | start |
| runtime-lifecycle | apps/dsh-desktop/src/runtime-provider.mjs | 3 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/agent-team-runtime.test.mjs | 1 | start |
| runtime-lifecycle | apps/dsh-desktop/test/background-scheduler-runtime.test.mjs | 2 | start |
| runtime-lifecycle | apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 1 | start |
| runtime-lifecycle | apps/dsh-desktop/test/install-recovery.test.mjs | 1 | start |
| runtime-lifecycle | apps/dsh-desktop/test/market-team-runtime.test.mjs | 1 | start |
| runtime-lifecycle | apps/dsh-desktop/test/packaged-release-browser-readiness.test.mjs | 1 | start |
| runtime-lifecycle | apps/dsh-desktop/test/packaged-release-browser-readiness.test.mjs | 2 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 1 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 29 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 19 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-frontend-assets.test.mjs | 1 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-integration.test.mjs | 3 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-integration.test.mjs | 1 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-shutdown-control.test.mjs | 2 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-shutdown-control.test.mjs | 2 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-startup-phase.test.mjs | 10 | start |
| runtime-lifecycle | apps/dsh-desktop/test/update-diagnostics.test.mjs | 2 | start |
| runtime-lifecycle | apps/dsh-desktop/test/updater.test.mjs | 1 | start |
| runtime-lifecycle | packages/dsh-particle-theme/src/client/index.ts | 1 | start |
| runtime-lifecycle | packages/dsh-particle-theme/tests/controller.spec.ts | 7 | start |
| runtime-lifecycle | packages/dsh-task-board/src/client/index.ts | 1 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/board-persistence.spec.tsx | 2 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/controller-persistence.spec.ts | 4 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/controller-use-cases.spec.ts | 1 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/controller.spec.ts | 11 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/work-home.spec.ts | 3 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/workspace-task-notes.spec.tsx | 1 | start |
| runtime-lifecycle | packages/dsh-web-ui-settings/tests/relay-connect.spec.ts | 6 | start |
| runtime-lifecycle | scripts/benchmark-evolution-network-faults.mjs | 1 | start |
| runtime-lifecycle | scripts/benchmark-evolution-skill-invocation.mjs | 1 | start |
| runtime-lifecycle | scripts/benchmark-evolution-task-settlement.mjs | 1 | start |
| runtime-lifecycle | scripts/verify-relay-stream-stability.mjs | 1 | start |
| runtime-lifecycle | scripts/verify-relay-stream-stability.mjs | 1 | stop |
| session | apps/dsh-desktop/scripts/release-plugins-host-fixture.mjs | 1 | create |
| session | apps/dsh-desktop/scripts/verify-describe-image-adaptation.mjs | 1 | create |
| session | apps/dsh-desktop/scripts/verify-release-installer.mjs | 1 | get |
| session | apps/dsh-desktop/src/conversation-import/session-bridge.mjs | 1 | create |
| session | apps/dsh-desktop/src/conversation-import/session-bridge.mjs | 1 | get |
| session | apps/dsh-desktop/test/conversation-import/batch-service.test.mjs | 2 | get |
| session | apps/dsh-desktop/test/conversation-import/host-persistence.test.mjs | 1 | get |
| session | packages/dsh-agent-inbox/src/index.ts | 2 | list |
| session | packages/dsh-aionui-panel/src/index.ts | 1 | get |
| session | packages/dsh-chat-artifacts/src/host/file-organizer-routes.ts | 4 | get |
| session | packages/dsh-chat-artifacts/src/host/mcp-app-bridge.ts | 1 | get |
| session | packages/dsh-chat-artifacts/src/host/office-tools.ts | 1 | get |
| session | packages/dsh-chat-artifacts/src/host/utility-download-route.ts | 2 | get |
| session | packages/dsh-chat-artifacts/src/index.ts | 3 | get |
| session | packages/dsh-desktop-compat/src/capability-request.ts | 1 | get |
| session | packages/dsh-desktop-compat/src/conversation-import-route.ts | 1 | create |
| session | packages/dsh-desktop-compat/src/conversation-import-route.ts | 3 | get |
| session | packages/dsh-desktop-compat/src/encrypted-sync-scope.ts | 1 | get |
| session | packages/dsh-desktop-compat/src/loop-guard.ts | 4 | get |
| session | packages/dsh-desktop-compat/src/mcp-sync/authorization.ts | 1 | get |
| session | packages/dsh-desktop-compat/src/ningbaiuse-registry.ts | 3 | get |
| session | packages/dsh-desktop-compat/src/routine-model-budget.ts | 3 | get |
| session | packages/dsh-desktop-compat/src/session-checkpoint-recovery.ts | 3 | get |
| session | packages/dsh-desktop-compat/src/session-title-checkpoint.ts | 2 | get |
| session | packages/dsh-desktop-compat/src/skill-distillation-source.ts | 2 | get |
| session | packages/dsh-desktop-compat/tests/conversation-import-route.spec.ts | 2 | get |
| session | packages/dsh-desktop-compat/tests/fixtures/mock-acp-server.mjs | 3 | get |
| session | packages/dsh-doc-ingest/src/host/media-tools.ts | 1 | get |
| session | packages/dsh-memory/src/client/QuickSearchDialog.tsx | 1 | get |
| session | packages/dsh-memory/src/index.ts | 1 | get |
| session | packages/dsh-memory/src/index.ts | 1 | list |
| session | packages/dsh-mode-switcher/src/client/mode-controller.ts | 1 | create |
| session | packages/dsh-mode-switcher/src/client/runtime-adapter.ts | 1 | create |
| session | packages/dsh-personal-prompt/src/index.ts | 1 | get |
| session | packages/dsh-release-plugin-adapter/src/client/whale-island/session-signals.ts | 1 | subscribe |
| session | packages/dsh-release-plugin-adapter/src/client/whale-island/station.ts | 1 | subscribe |
| session | packages/dsh-remote-web-ui/src/mobile-api-secure.ts | 1 | create |
| session | packages/dsh-remote-web-ui/src/mobile-api-secure.ts | 1 | list |
| session | packages/dsh-remote-web-ui/src/mobile-api-secure.ts | 1 | prompt |
| session | packages/dsh-remote-web-ui/src/mobile/views/SessionListView.tsx | 1 | create |
| session | packages/dsh-remote-web-ui/tests/mobile-gateway-peer.spec.ts | 1 | list |
| session | packages/dsh-task-board/src/client/index.ts | 1 | create |
| session | packages/dsh-task-board/src/core/execution.ts | 1 | create |
| session | packages/dsh-task-board/src/core/worktree-execution.ts | 1 | prompt |
| session | packages/dsh-task-board/src/core/worktree-execution.ts | 1 | subscribe |
| session | packages/dsh-user-scope/src/index.ts | 1 | list |
| session | packages/dsh-utility-kit/src/index.ts | 1 | get |
| session | packages/dsh-value-mode/src/core/state.ts | 2 | get |
| session | packages/dsh-web-ui-settings/src/client/MessageBranch.tsx | 1 | get |
| session | packages/dsh-web-ui-settings/src/client/ProjectDialog.tsx | 1 | subscribe |
| session | packages/dsh-web-ui-settings/src/client/SessionDraftIndicator.tsx | 1 | get |
| session | packages/dsh-web-ui-settings/src/client/project-list.ts | 1 | get |
| session | packages/dsh-web-ui-settings/src/client/workspace-navigation.ts | 2 | get |
| session | scripts/dsh-candidate-execution.mjs | 1 | get |
| session | scripts/dsh-candidate-execution.mjs | 1 | prompt |
| session | scripts/dsh-candidate-execution.mjs | 1 | subscribe |
| slot | packages/dsh-agent-inbox/src/client/Panel.tsx | 1 | conversation.session.header.actions |
| slot | packages/dsh-agent-inbox/src/client/Panel.tsx | 1 | sidebar.footer.action |
| slot | packages/dsh-agent-inbox/src/client/Panel.tsx | 1 | web-ui.plugin.item |
| slot | packages/dsh-aionui-panel/src/client/index.ts | 1 | conversation.input.dock |
| slot | packages/dsh-aionui-panel/src/client/index.ts | 1 | conversation.input.left |
| slot | packages/dsh-aionui-panel/src/client/native-browser.tsx | 1 | conversation.input.left |
| slot | packages/dsh-aionui-panel/src/client/native-browser.tsx | 1 | sidebar.right.pane.tab |
| slot | packages/dsh-aionui-panel/src/client/native-panels.tsx | 1 | sidebar.right.pane.tab |
| slot | packages/dsh-chat-artifacts/src/client/index.ts | 1 | conversation.chat.assistant-actions |
| slot | packages/dsh-chat-artifacts/src/client/index.ts | 1 | conversation.chat.markdown.fence |
| slot | packages/dsh-chat-artifacts/src/client/index.ts | 1 | conversation.chat.node |
| slot | packages/dsh-chat-artifacts/src/client/index.ts | 1 | conversation.chat.turnTail |
| slot | packages/dsh-chat-artifacts/src/client/index.ts | 1 | shell.overlay |
| slot | packages/dsh-chat-artifacts/src/client/index.ts | 1 | sidebar.footer.action |
| slot | packages/dsh-chat-artifacts/src/client/index.ts | 1 | tool.call.toolview |
| slot | packages/dsh-checkpoints/src/client/index.ts | 1 | conversation.chat.turnTail |
| slot | packages/dsh-checkpoints/src/client/index.ts | 1 | conversation.session.panel.section |
| slot | packages/dsh-checkpoints/src/client/index.ts | 1 | conversation.session.panel.section.actions |
| slot | packages/dsh-council/src/client/index.ts | 1 | conversation.chat.commandview |
| slot | packages/dsh-council/src/client/index.ts | 1 | conversation.input.dock |
| slot | packages/dsh-data-location/src/client/Panel.tsx | 1 | web-ui.plugin.item |
| slot | packages/dsh-doc-ingest/src/client/index.ts | 1 | conversation.chat.turnTail |
| slot | packages/dsh-git-graph/src/client/index.ts | 1 | conversation.input.left |
| slot | packages/dsh-im-hub/src/client/index.ts | 1 | web-ui.plugin.item |
| slot | packages/dsh-live-stats/src/client/index.ts | 1 | conversation.composer.dock |
| slot | packages/dsh-live-stats/src/client/index.ts | 1 | desktop.usage.delegated-cost |
| slot | packages/dsh-live-stats/src/client/index.ts | 1 | web-ui.plugin.item |
| slot | packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 1 | conversation.hero.frame |
| slot | packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 1 | conversation.input.model.options |
| slot | packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 1 | conversation.input.model.pane |
| slot | packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 1 | conversation.input.right |
| slot | packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 1 | model-preferences.menu.options |
| slot | packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 1 | model-preferences.menu.pane |
| slot | packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 1 | sidebar.right.pane.tab |
| slot | packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 1 | web-ui.plugin.item |
| slot | packages/dsh-memory/src/client/index.ts | 1 | conversation.chat.turnTail |
| slot | packages/dsh-memory/src/client/index.ts | 1 | conversation.session.panel.section |
| slot | packages/dsh-memory/src/client/index.ts | 1 | conversation.session.panel.section.actions |
| slot | packages/dsh-memory/src/client/index.ts | 1 | shell.overlay |
| slot | packages/dsh-memory/src/client/index.ts | 1 | sidebar.right.tab.files.actions |
| slot | packages/dsh-memory/src/client/index.ts | 1 | web-ui.plugin.item |
| slot | packages/dsh-mode-switcher/src/client/index.ts | 1 | conversation.session.header.actions |
| slot | packages/dsh-model-preferences/src/client/index.ts | 1 | conversation.input.model |
| slot | packages/dsh-model-preferences/src/client/index.ts | 1 | settings.models.footer |
| slot | packages/dsh-particle-theme/src/client/index.ts | 1 | web-ui.plugin.item |
| slot | packages/dsh-personal-prompt/src/client/index.ts | 1 | web-ui.plugin.item |
| slot | packages/dsh-pet/src/client/index.ts | 1 | web-ui.plugin.item |
| slot | packages/dsh-privacy-shield/src/client/index.ts | 1 | conversation.composer.dock |
| slot | packages/dsh-privacy-shield/src/client/index.ts | 1 | conversation.hero.options |
| slot | packages/dsh-privacy-shield/src/client/index.ts | 1 | settings.section |
| slot | packages/dsh-release-plugin-adapter/src/client/adapter.tsx | 1 | conversation.composer.dock |
| slot | packages/dsh-release-plugin-adapter/src/client/adapter.tsx | 1 | settings.section |
| slot | packages/dsh-release-plugin-adapter/src/client/whale-island/install.tsx | 1 | conversation.hero.options |
| slot | packages/dsh-release-plugin-adapter/src/client/whale-island/install.tsx | 1 | conversation.session.header.actions |
| slot | packages/dsh-release-plugin-adapter/src/client/whale-island/install.tsx | 1 | main |
| slot | packages/dsh-release-plugin-adapter/src/client/whale-island/install.tsx | 1 | shell.overlay |
| slot | packages/dsh-remote-web-ui/src/client/index.ts | 1 | conversation.session.header.actions |
| slot | packages/dsh-remote-web-ui/src/client/index.ts | 1 | sidebar.footer.action |
| slot | packages/dsh-remote-web-ui/src/client/index.ts | 1 | sidebar.remote |
| slot | packages/dsh-remote-web-ui/src/client/index.ts | 1 | web-ui.plugin.item |
| slot | packages/dsh-task-board/src/client/index.ts | 1 | conversation.hero.options |
| slot | packages/dsh-task-board/src/client/index.ts | 1 | web-ui.plugin.item |
| slot | packages/dsh-tool-describe-image/src/client/index.ts | 1 | web-ui.plugin.item |
| slot | packages/dsh-value-mode/src/client/index.ts | 1 | conversation.session.header.actions |
| slot | packages/dsh-value-mode/src/client/index.ts | 1 | web-ui.plugin.item |
| slot | packages/dsh-web-ui-settings/src/client/ComposerDeliveryMenu.tsx | 1 | conversation.input.dock |
| slot | packages/dsh-web-ui-settings/src/client/ComposerDeliveryMenu.tsx | 1 | conversation.input.right |
| slot | packages/dsh-web-ui-settings/src/client/EncryptedSyncCard.tsx | 1 | conversation.input.dock |
| slot | packages/dsh-web-ui-settings/src/client/MessageBranch.tsx | 1 | conversation.chat.user-actions |
| slot | packages/dsh-web-ui-settings/src/client/SessionDraftIndicator.tsx | 1 | conversation.hero.options |
| slot | packages/dsh-web-ui-settings/src/client/SessionDraftIndicator.tsx | 1 | conversation.input.dock |
| slot | packages/dsh-web-ui-settings/src/client/SessionDraftIndicator.tsx | 1 | sidebar.session.row.hover |
| slot | packages/dsh-web-ui-settings/src/client/SessionDraftIndicator.tsx | 1 | sidebar.session.row.trailing |
| slot | packages/dsh-web-ui-settings/src/client/desktop-native-settings.tsx | 3 | settings.section |
| slot | packages/dsh-web-ui-settings/src/client/desktop-native-settings.tsx | 2 | settings.section.icon |
| slot | packages/dsh-web-ui-settings/src/client/desktop-preset-navigation.ts | 1 | conversation.input.right |
| slot | packages/dsh-web-ui-settings/src/client/index.ts | 1 | conversation.chat.turnTail |
| slot | packages/dsh-web-ui-settings/src/client/index.ts | 1 | plugins.row.config |
| slot | packages/dsh-web-ui-settings/src/client/index.ts | 1 | root |
| slot | packages/dsh-web-ui-settings/src/client/index.ts | 2 | settings.models.footer |
| slot | packages/dsh-web-ui-settings/src/client/index.ts | 2 | settings.section |
| slot | packages/dsh-web-ui-settings/src/client/index.ts | 2 | sidebar.footer.action |
| slot | packages/dsh-web-ui-settings/src/client/index.ts | 1 | sidebar.workspaces.header.action |
| slot | packages/dsh-web-ui-settings/src/client/index.ts | 2 | web-ui.plugin.item |
| slot | packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 1 | conversation.input.left |
| slot | packages/dsh-web-ui-settings/src/client/work-mode/StarterPromptDock.tsx | 1 | conversation.input.dock |
| slot | packages/dsh-win-control/src/client/index.ts | 1 | conversation.input.left |
| slot | packages/dsh-win-control/src/client/index.ts | 1 | conversation.input.model.options |
| slot | packages/dsh-win-control/src/client/index.ts | 1 | model-preferences.menu.options |
| slot | packages/dsh-win-control/src/client/index.ts | 1 | web-ui.plugin.item |
| slot | packages/nbfast/src/client/index.ts | 1 | conversation.composer.dock |
| slot | packages/nbfast/src/client/index.ts | 1 | web-ui.plugin.item |
| slot | packages/skins/skin-center/src/client/index.ts | 1 | settings.section |
| slot | packages/skins/skin-center/src/client/index.ts | 1 | web-ui.plugin.item |
| workspace | apps/dsh-desktop/src/conversation-import/session-bridge.mjs | 1 | create |
| workspace | gallery/bundles.js | 2 | list |
| workspace | packages/dsh-checkpoints/src/host/service.ts | 1 | list |
| workspace | packages/dsh-local-search/src/host/service.ts | 3 | list |
| workspace | packages/dsh-remote-web-ui/src/mobile-api-secure.ts | 1 | list |
| workspace | packages/dsh-remote-web-ui/src/mobile/views/WorkspaceView.tsx | 1 | list |
| workspace | packages/dsh-remote-web-ui/tests/mobile-gateway-peer.spec.ts | 1 | list |
| workspace | packages/dsh-web-ui-settings/src/client/ProjectDialog.tsx | 1 | create |
| workspace | packages/skins/ths/src/client/index.ts | 1 | list |
| workspace | packages/skins/trading/src/client/index.ts | 1 | list |
