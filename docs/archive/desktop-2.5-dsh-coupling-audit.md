# Desktop 2.5 DSH coupling audit

Authoritative Desktop version: 6.2.0.

Stable DSH package version: 0.2.3-alpha.2.

Lockfile SHA-256: `6be4cf6914ef1b1c64b5e005f7f43b848249fb373e9a570a60fbde2e38ea5d55`.

Capability discovery is compatibility evidence only. Renderer surface identity, channel allowlists, and argument validation remain the authorization boundary.

## Classification summary

| Classification | Count |
| --- | ---: |
| public-stable | 497 |
| public-experimental | 230 |
| compatibility-patch | 93 |
| private-high-risk | 1 |

## Direct imports, dynamic imports, and requires

| File | Line | Kind | Specifier | Type-only | Classification | Controlled |
| --- | ---: | --- | --- | --- | --- | --- |
| apps/dsh-desktop/scripts/conversation-history-fixture.mjs | 3 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| apps/dsh-desktop/scripts/conversation-history-fixture.mjs | 4 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| apps/dsh-desktop/scripts/verify-sidebar-installed-profile.mjs | 6 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/scripts/verify-sidebar-package-pipeline.mjs | 7 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/scripts/verify-window-chrome.mjs | 9 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| apps/dsh-desktop/scripts/verify-window-chrome.mjs | 10 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| apps/dsh-desktop/scripts/verify-workspace-relocation.mjs | 12 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| apps/dsh-desktop/scripts/verify-workspace-relocation.mjs | 13 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| apps/dsh-desktop/src/atomic-write-adapter.mjs | 6 | static-import | @deepseek-ai/dsh-atomic-write | no | public-stable | yes |
| apps/dsh-desktop/src/runtime-client-hmr.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | yes |
| apps/dsh-desktop/src/runtime-community-index.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/src/runtime-config-editor.mjs | 1 | static-import | @deepseek-ai/dsh-config-editor | no | public-stable | no |
| apps/dsh-desktop/src/runtime-config-identity.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/src/runtime-launcher.mjs | 7 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/src/runtime-launcher.mjs | 20 | static-import | @deepseek-ai/dsh-cmdline | no | public-stable | no |
| apps/dsh-desktop/src/runtime-launcher.mjs | 21 | static-import | @deepseek-ai/dsh-http-proxy | no | public-stable | no |
| apps/dsh-desktop/src/runtime-launcher.mjs | 22 | static-import | @deepseek-ai/dsh-launch-environment | no | public-stable | no |
| apps/dsh-desktop/src/runtime-legacy-settings.mjs | 8 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/src/runtime-legacy-settings.mjs | 9 | static-import | @deepseek-ai/dsh-llm-deepseek | no | public-stable | no |
| apps/dsh-desktop/src/runtime-legacy-settings.mjs | 10 | static-import | @deepseek-ai/dsh-settings | no | public-stable | no |
| apps/dsh-desktop/src/runtime-market-team-compat.mjs | 3 | static-import | @deepseek-ai/dsh-agent | no | public-stable | yes |
| apps/dsh-desktop/src/runtime-market-team-compat.mjs | 4 | static-import | @deepseek-ai/dsh-system-prompt | no | public-stable | yes |
| apps/dsh-desktop/src/runtime-remote-web-patches.mjs | 1 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | yes |
| apps/dsh-desktop/src/runtime-subagent-list-compat.mjs | 2 | static-import | @deepseek-ai/dsh-scope | no | public-stable | yes |
| apps/dsh-desktop/src/skill-market-sdk-adapter.mjs | 1 | static-export | @deepseek-ai/dsh-app-boot | no | public-stable | yes |
| apps/dsh-desktop/src/skill-market-sdk-adapter.mjs | 2 | static-export | @deepseek-ai/dsh-home-paths | no | public-stable | yes |
| apps/dsh-desktop/test/conversation-history-fixture.test.mjs | 29 | dynamic-import | @deepseek-ai/dsh-session | no | public-stable | no |
| apps/dsh-desktop/test/conversation-import/service.test.mjs | 10 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| apps/dsh-desktop/test/conversation-import/session-bridge-transaction.test.mjs | 5 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| apps/dsh-desktop/test/conversation-import/transcript-protocol-events.test.mjs | 3 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 10 | static-import | @deepseek-ai/dsh-session-projection | no | public-stable | no |
| apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 11 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 12 | static-import | @deepseek-ai/dsh-scope | no | public-stable | no |
| apps/dsh-desktop/test/fixtures/verify-legacy-user-snapshot.mjs | 8 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| apps/dsh-desktop/test/manual-compaction.test.mjs | 5 | static-import | @deepseek-ai/dsh-command-compact | no | public-stable | no |
| apps/dsh-desktop/test/manual-compaction.test.mjs | 6 | static-import | @deepseek-ai/dsh-compaction-basic | no | public-stable | no |
| apps/dsh-desktop/test/manual-compaction.test.mjs | 7 | static-import | @deepseek-ai/dsh-compaction | no | public-stable | no |
| apps/dsh-desktop/test/manual-compaction.test.mjs | 13 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| apps/dsh-desktop/test/manual-compaction.test.mjs | 19 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| apps/dsh-desktop/test/manual-compaction.test.mjs | 20 | static-import | @deepseek-ai/dsh-session-projection | no | public-stable | no |
| apps/dsh-desktop/test/manual-compaction.test.mjs | 21 | static-import | @deepseek-ai/dsh-token-meter | no | public-stable | no |
| apps/dsh-desktop/test/runtime-agent-team-migration.test.mjs | 4 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/runtime-client-hmr.test.mjs | 3 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/runtime-community-index.test.mjs | 6 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/runtime-config-editor.test.mjs | 8 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/runtime-legacy-settings.test.mjs | 11 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/runtime-legacy-settings.test.mjs | 691 | dynamic-import | @deepseek-ai/dsh-llm-deepseek | no | public-stable | no |
| apps/dsh-desktop/test/runtime-legacy-settings.test.mjs | 709 | dynamic-import | @deepseek-ai/dsh-llm-deepseek | no | public-stable | no |
| apps/dsh-desktop/test/runtime-permission-presets.test.mjs | 9 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/runtime-profile-composition.test.mjs | 10 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/runtime-profile-recovery-order.test.mjs | 6 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/sidebar-runtime-compatibility.test.mjs | 7 | static-import | @deepseek-ai/dsh-app-boot | no | public-stable | no |
| apps/dsh-desktop/test/skill-market-side-effects.test.mjs | 83 | dynamic-import | @deepseek-ai/dsh-session-projection | no | public-stable | no |
| packages/dsh-agent-inbox/src/client/Panel.tsx | 3 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-agent-inbox/src/client/Panel.tsx | 4 | static-import | @deepseek-ai/dsh-client-ui-sidebar/client | yes | public-experimental | no |
| packages/dsh-agent-inbox/src/client/Panel.tsx | 5 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-agent-inbox/src/client/Panel.tsx | 6 | static-import | @deepseek-ai/dsh-client-ui-workspace/client | yes | public-experimental | no |
| packages/dsh-agent-inbox/src/client/Panel.tsx | 7 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-agent-inbox/src/client/Panel.tsx | 8 | static-import | @deepseek-ai/dsh-session/types | yes | public-stable | no |
| packages/dsh-agent-inbox/src/client/Panel.tsx | 9 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-agent-inbox/src/host/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-session | no | public-stable | yes |
| packages/dsh-agent-inbox/src/host/sdk-adapter.ts | 2 | static-export | @deepseek-ai/dsh-session/types | no | public-stable | yes |
| packages/dsh-agent-inbox/src/host/sdk-adapter.ts | 3 | static-export | @deepseek-ai/dsh-user-approval | no | public-stable | yes |
| packages/dsh-agent-inbox/src/host/sdk-adapter.ts | 4 | static-export | @deepseek-ai/dsh-user-approval/types | yes | public-stable | yes |
| packages/dsh-agent-inbox/src/index.ts | 6 | static-import | @deepseek-ai/dsh-user-approval | yes | public-stable | no |
| packages/dsh-agent-inbox/src/index.ts | 7 | static-import | @deepseek-ai/dsh-user-approval/types | yes | public-stable | no |
| packages/dsh-agent-inbox/src/index.ts | 8 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-agent-inbox/src/index.ts | 9 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-agent-inbox/src/index.ts | 10 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-agent-inbox/tests/inbox.spec.ts | 3 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-aionui-panel/src/client/ScreenshotButton.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-aionui-panel/src/client/current-session.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/current-session.ts | 2 | static-import | @deepseek-ai/dsh-session/types | yes | public-stable | no |
| packages/dsh-aionui-panel/src/client/desktop-screenshot.ts | 1 | static-import | @deepseek-ai/dsh-session/types | yes | public-stable | no |
| packages/dsh-aionui-panel/src/client/drag/DragFileInlay.tsx | 16 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-aionui-panel/src/client/drag/DragFileInlay.tsx | 17 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/index.ts | 17 | static-import | @deepseek-ai/dsh-session/types | yes | public-stable | no |
| packages/dsh-aionui-panel/src/client/index.ts | 18 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-aionui-panel/src/client/index.ts | 19 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/index.ts | 20 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/index.ts | 22 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/index.ts | 35 | static-import | @deepseek-ai/dsh-client-ui-sidebar-right/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/native-browser.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-aionui-panel/src/client/native-browser.tsx | 5 | static-import | @deepseek-ai/dsh-client-ui-sidebar-right/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/native-panels.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-aionui-panel/src/client/native-panels.tsx | 4 | static-import | @deepseek-ai/dsh-client-ui-sidebar-right/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/native-preview.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-sidebar-right/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/session-selection.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-aionui-panel/src/client/session-selection.ts | 2 | static-import | @deepseek-ai/dsh-session/types | yes | public-stable | no |
| packages/dsh-aionui-panel/src/host/gate.ts | 12 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-aionui-panel/src/host/git-service.ts | 14 | static-import | @deepseek-ai/dsh-subprocess | yes | public-stable | no |
| packages/dsh-aionui-panel/src/host/git-service.ts | 15 | static-import | @deepseek-ai/dsh-subprocess | yes | public-stable | no |
| packages/dsh-aionui-panel/src/host/routes.ts | 12 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-aionui-panel/src/index.ts | 18 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-aionui-panel/src/index.ts | 19 | static-import | @deepseek-ai/dsh-subprocess | yes | public-stable | no |
| packages/dsh-aionui-panel/src/index.ts | 20 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-aionui-panel/src/index.ts | 21 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | no |
| packages/dsh-aionui-panel/tests/desktop-screenshot.spec.ts | 2 | static-import | @deepseek-ai/dsh-session/types | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/ArtifactCard.tsx | 2 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-chat-artifacts/src/client/ArtifactCard.tsx | 6 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/ArtifactFenceEnhancer.tsx | 2 | static-import | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/ArtifactFenceEnhancer.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/ArtifactFullscreenModal.tsx | 2 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-chat-artifacts/src/client/ArtifactFullscreenModal.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/ArtifactLiveNode.tsx | 2 | static-import | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/ArtifactLiveNode.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/ArtifactLiveNode.tsx | 4 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/ArtifactToolRow.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-chat-artifacts/src/client/ArtifactToolRow.tsx | 5 | static-import | @deepseek-ai/dsh-client-ui-tool/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/ArtifactToolRow.tsx | 6 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/ArtifactToolRow.tsx | 7 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/ArtifactTurnTail.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/ArtifactTurnTail.tsx | 2 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/FileOrganizationUndoCard.tsx | 2 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/McpAppFrame.tsx | 5 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/UtilityAttachmentCard.tsx | 2 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/artifact-transcript.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/index.ts | 11 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/index.ts | 12 | static-import | @deepseek-ai/dsh-client-ui-tool/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/index.ts | 13 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/client/index.ts | 14 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/src/client/sdk-adapter.ts | 5 | static-export | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | yes |
| packages/dsh-chat-artifacts/src/client/sdk-adapter.ts | 6 | static-export | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | yes |
| packages/dsh-chat-artifacts/src/client/sdk-adapter.ts | 7 | static-export | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | yes |
| packages/dsh-chat-artifacts/src/client/sdk-adapter.ts | 8 | static-export | @deepseek-ai/dsh-session/types | yes | public-stable | yes |
| packages/dsh-chat-artifacts/src/core/artifact-index.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/core/artifact-index.ts | 2 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/core/artifact-index.ts | 3 | static-import | @deepseek-ai/dsh-session-projection | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/host/diagram-runtime.ts | 4 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/host/file-organizer-routes.ts | 4 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/host/mcp-app-bridge.ts | 3 | static-import | @deepseek-ai/dsh-user-approval | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/host/mcp-app-bridge.ts | 4 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/host/mcp-app-routes.ts | 2 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/host/mcp-app-servers.ts | 3 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/host/mcp-app-servers.ts | 4 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/host/office-tools.ts | 2 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-chat-artifacts/src/host/private-app-sdk.ts | 1 | static-export | @deepseek-ai/dsh-host-webserver | yes | public-stable | yes |
| packages/dsh-chat-artifacts/src/host/private-app-sdk.ts | 2 | static-export | @deepseek-ai/dsh-tools | no | public-stable | yes |
| packages/dsh-chat-artifacts/src/host/utility-download-route.ts | 9 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/host/utility-download-route.ts | 10 | static-import | @deepseek-ai/dsh-session-projection | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/index.ts | 20 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/index.ts | 21 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | no |
| packages/dsh-chat-artifacts/src/index.ts | 22 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-chat-artifacts/src/index.ts | 23 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-chat-artifacts/tests/file-organization-undo.spec.ts | 4 | static-import | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | no |
| packages/dsh-chat-artifacts/tests/file-organization-undo.spec.ts | 5 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-chat-artifacts/tests/mcp-app-host.spec.ts | 3 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-chat-artifacts/tests/tool.spec.ts | 4 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | no |
| packages/dsh-chat-artifacts/tests/tool.spec.ts | 5 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-chat-artifacts/tests/tool.spec.ts | 6 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| packages/dsh-chat-artifacts/tests/tool.spec.ts | 7 | static-import | @deepseek-ai/dsh-session-projection | no | public-stable | no |
| packages/dsh-chat-artifacts/tests/tool.spec.ts | 8 | static-import | @deepseek-ai/dsh-system-prompt | no | public-stable | no |
| packages/dsh-chat-artifacts/tests/tool.spec.ts | 9 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-chat-artifacts/tests/tool.spec.ts | 10 | static-import | @deepseek-ai/dsh-tool-executor-native | no | public-stable | no |
| packages/dsh-checkpoints/src/client/CheckpointDialog.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-checkpoints/src/client/CheckpointTurnTail.tsx | 1 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-checkpoints/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-checkpoints/src/client/index.ts | 3 | static-import | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | no |
| packages/dsh-checkpoints/src/client/index.ts | 4 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-checkpoints/src/client/index.ts | 5 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-checkpoints/src/core/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-atomic-write | no | public-stable | yes |
| packages/dsh-checkpoints/src/host/routes.ts | 3 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-checkpoints/src/host/sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-home-paths | no | public-stable | yes |
| packages/dsh-checkpoints/src/index.ts | 2 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | no |
| packages/dsh-checkpoints/src/index.ts | 3 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-checkpoints/src/index.ts | 4 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-checkpoints/src/index.ts | 5 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-checkpoints/src/index.ts | 6 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-council/src/client/sdk-adapter.ts | 2 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | yes |
| packages/dsh-council/src/client/sdk-adapter.ts | 3 | static-import | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | yes |
| packages/dsh-council/src/client/sdk-adapter.ts | 4 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | yes |
| packages/dsh-council/src/client/sdk-adapter.ts | 5 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | yes |
| packages/dsh-council/src/host/sdk-adapter.ts | 2 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | yes |
| packages/dsh-council/src/host/sdk-adapter.ts | 3 | static-import | @deepseek-ai/dsh-commands | yes | public-stable | yes |
| packages/dsh-council/src/host/sdk-adapter.ts | 4 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | yes |
| packages/dsh-data-location/src/client/Panel.tsx | 2 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-data-location/src/client/Panel.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-data-location/src/client/Panel.tsx | 4 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-desktop-client-hmr/src/client/bridge.ts | 1 | static-import | @deepseek-ai/dsh-client-modules/client | yes | public-experimental | no |
| packages/dsh-desktop-client-hmr/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-modules/client | yes | public-experimental | no |
| packages/dsh-desktop-client-hmr/src/index.ts | 5 | static-import | @deepseek-ai/dsh-client-connection | yes | public-stable | no |
| packages/dsh-desktop-client-hmr/src/index.ts | 6 | static-import | @deepseek-ai/dsh-client-modules | yes | public-stable | no |
| packages/dsh-desktop-client-hmr/src/index.ts | 7 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-desktop-compat/src/acp/acp-files.ts | 3 | static-import | @deepseek-ai/dsh-atomic-write | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/acp/acp-routes.ts | 7 | static-import | @deepseek-ai/dsh-host-webserver | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/acp/acp-routes.ts | 8 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/acp/acp-state-store.ts | 3 | static-import | @deepseek-ai/dsh-atomic-write | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/acp/acp-transcript.ts | 5 | static-import | @deepseek-ai/dsh-atomic-write | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/agent-wsl-tool.ts | 5 | static-import | @deepseek-ai/dsh-agent | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/agent-wsl-tool.ts | 6 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/background-scheduler-runner.ts | 13 | static-import | @deepseek-ai/dsh-agent | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/background-scheduler-runner.ts | 14 | static-import | @deepseek-ai/dsh-agent-default-model | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/background-scheduler-runner.ts | 15 | static-import | @deepseek-ai/dsh-llm | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/background-scheduler-runner.ts | 16 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/background-scheduler-runner.ts | 17 | static-import | @deepseek-ai/dsh-session-persistence | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/background-scheduler-runner.ts | 18 | static-import | @deepseek-ai/dsh-session-query | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/background-scheduler-runner.ts | 19 | static-import | @deepseek-ai/dsh-workspace | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/capability-request.ts | 2 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/connectors/connector-config-store.ts | 4 | static-import | @deepseek-ai/dsh-atomic-write | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/connectors/connector-file-lock.ts | 1 | static-import | @deepseek-ai/dsh-atomic-write | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/connectors/connector-registry-service.ts | 10 | static-import | @deepseek-ai/dsh-atomic-write | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/connectors/connector-routes.ts | 3 | static-import | @deepseek-ai/dsh-host-webserver | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/connectors/scoped-tencent-docs.ts | 2 | static-import | @deepseek-ai/dsh-agent | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/connectors/scoped-tencent-docs.ts | 3 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/connectors/scoped-tencent-docs.ts | 70 | dynamic-import | @deepseek-ai/dsh-mcp-client | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/connectors/secret-vault.ts | 4 | static-import | @deepseek-ai/dsh-atomic-write | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/control-tool-approval.ts | 2 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/conversation-import-route.ts | 7 | static-import | @deepseek-ai/dsh-host-webserver | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/conversation-import-route.ts | 8 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/conversation-import-route.ts | 9 | static-import | @deepseek-ai/dsh-session | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/conversation-import-route.ts | 10 | static-import | @deepseek-ai/dsh-session-persistence | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/conversation-import-route.ts | 11 | static-import | @deepseek-ai/dsh-workspace | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/encrypted-sync-scope.ts | 2 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/encrypted-sync-scope.ts | 3 | static-import | @deepseek-ai/dsh-host-webserver | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/encrypted-sync-scope.ts | 4 | static-import | @deepseek-ai/dsh-workspace | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/folder-watch-tool.ts | 5 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/folder-watch-tool.ts | 6 | static-import | @deepseek-ai/dsh-workspace | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/index.ts | 2 | static-import | @deepseek-ai/dsh-agent | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/index.ts | 3 | static-import | @deepseek-ai/dsh-agent-default-model | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/index.ts | 4 | static-import | @deepseek-ai/dsh-session | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/index.ts | 5 | static-import | @deepseek-ai/dsh-session-persistence | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/index.ts | 6 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/index.ts | 7 | static-import | @deepseek-ai/dsh-workspace | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/mcp-sync/authorization.ts | 2 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/mcp-sync/conversation-settings.ts | 2 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/mcp-sync/tool.ts | 2 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-play-store.ts | 7 | static-import | @deepseek-ai/dsh-session | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-play-store.ts | 8 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-play-store.ts | 9 | static-import | @deepseek-ai/dsh-workspace | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-replay.ts | 3 | static-import | @deepseek-ai/dsh-llm | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-replay.ts | 4 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-replay.ts | 5 | static-import | @deepseek-ai/dsh-tools/pipeline | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-targets.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-tool.ts | 2 | static-import | @deepseek-ai/dsh-llm/types | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-tool.ts | 3 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-verification.ts | 1 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-visual.ts | 2 | static-import | @deepseek-ai/dsh-llm/types | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/ningbaiuse-visual.ts | 3 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/personal-routines.ts | 6 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/recovery.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/recovery.ts | 2 | static-import | @deepseek-ai/dsh-llm | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/recovery.ts | 3 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/recovery.ts | 4 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-checkpoint-recovery.ts | 1 | static-import | @deepseek-ai/dsh-session-persistence | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-checkpoint-recovery.ts | 2 | static-import | @deepseek-ai/dsh-session-projection-cache | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-checkpoint-recovery.ts | 3 | static-import | @deepseek-ai/dsh-session | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-recovery.ts | 2 | static-import | @deepseek-ai/dsh-session-format-catalog | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-recovery.ts | 3 | static-import | @deepseek-ai/dsh-session-persistence | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-title-checkpoint.ts | 2 | static-import | @deepseek-ai/dsh-session | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/session-title-checkpoint.ts | 3 | static-import | @deepseek-ai/dsh-session-projection-cache | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/tool-call-normalization.ts | 2 | static-import | @deepseek-ai/dsh-llm | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/tool-call-normalization.ts | 3 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/transcript-balance.ts | 2 | static-import | @deepseek-ai/dsh-llm | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/watch-rule-store.ts | 4 | static-import | @deepseek-ai/dsh-atomic-write | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/web-change-watch-tool.ts | 4 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/workspace-file-open-route.ts | 6 | static-import | @deepseek-ai/dsh-host-webserver | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/src/workspace-file-open-route.ts | 7 | static-import | @deepseek-ai/dsh-workspace | yes | compatibility-patch | yes |
| packages/dsh-desktop-compat/tests/background-scheduler-runner.spec.ts | 2 | static-import | @deepseek-ai/dsh-agent | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/background-scheduler-runner.spec.ts | 3 | static-import | @deepseek-ai/dsh-llm | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/capability-request.spec.ts | 2 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/conversation-import-route.spec.ts | 4 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/conversation-import-route.spec.ts | 5 | static-import | @deepseek-ai/dsh-session | yes | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/conversation-import-route.spec.ts | 6 | static-import | @deepseek-ai/dsh-llm | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/conversation-settings.spec.ts | 2 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/folder-watch-rules.spec.ts | 6 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/legacy-subagent-recovery.spec.ts | 7 | static-import | @deepseek-ai/dsh-session-format-catalog | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/legacy-subagent-recovery.spec.ts | 8 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/mcp-sync.spec.ts | 5 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/session-checkpoint-recovery.spec.ts | 3 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/session-checkpoint-recovery.spec.ts | 4 | static-import | @deepseek-ai/dsh-llm | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/session-sdk-fixture.ts | 1 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | yes |
| packages/dsh-desktop-compat/tests/session-title-checkpoint.spec.ts | 3 | static-import | @deepseek-ai/dsh-session | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/tool-call-normalization.spec.ts | 3 | static-import | @deepseek-ai/dsh-llm | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/tool-call-normalization.spec.ts | 4 | static-import | @deepseek-ai/dsh-llm | yes | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/tool-call-normalization.spec.ts | 5 | static-import | @deepseek-ai/dsh-tools | no | compatibility-patch | no |
| packages/dsh-desktop-compat/tests/web-change-watch-tool.spec.ts | 5 | static-import | @deepseek-ai/dsh-tools | yes | compatibility-patch | no |
| packages/dsh-desktop-pipe-webserver/lib/index.mjs | 6 | static-import | @deepseek-ai/dsh-host-webserver | no | public-stable | yes |
| packages/dsh-desktop-repair/src/index.ts | 4 | static-import | @deepseek-ai/dsh-agent | no | public-stable | yes |
| packages/dsh-desktop-repair/src/index.ts | 5 | static-import | @deepseek-ai/dsh-llm | no | public-stable | yes |
| packages/dsh-desktop-repair/src/index.ts | 6 | static-import | @deepseek-ai/dsh-session | no | public-stable | yes |
| packages/dsh-desktop-repair/src/index.ts | 7 | static-import | @deepseek-ai/dsh-agent-default-model | yes | public-stable | yes |
| packages/dsh-desktop-repair/src/index.ts | 8 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | yes |
| packages/dsh-desktop-repair/src/index.ts | 9 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | yes |
| packages/dsh-desktop-repair/src/model-runner.ts | 1 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | yes |
| packages/dsh-desktop-repair/src/tools.ts | 15 | static-import | @deepseek-ai/dsh-tools | no | public-stable | yes |
| packages/dsh-doc-ingest/src/client/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | yes |
| packages/dsh-doc-ingest/src/client/sdk-adapter.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | yes |
| packages/dsh-doc-ingest/src/client/sdk-adapter.ts | 3 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | yes |
| packages/dsh-doc-ingest/src/client/sdk-adapter.ts | 7 | static-export | @deepseek-ai/dsh-client-ui-chat/client | yes | public-experimental | yes |
| packages/dsh-doc-ingest/src/client/sdk-adapter.ts | 8 | static-export | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | yes |
| packages/dsh-doc-ingest/src/host/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-attachment | yes | public-stable | yes |
| packages/dsh-doc-ingest/src/host/sdk-adapter.ts | 2 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | yes |
| packages/dsh-doc-ingest/src/host/sdk-adapter.ts | 3 | static-import | @deepseek-ai/dsh-session | yes | public-stable | yes |
| packages/dsh-doc-ingest/src/host/sdk-adapter.ts | 6 | static-export | @deepseek-ai/dsh-host-webserver | yes | public-stable | yes |
| packages/dsh-doc-ingest/src/host/sdk-adapter.ts | 7 | static-export | @deepseek-ai/dsh-tools | yes | public-stable | yes |
| packages/dsh-doc-ingest/src/index.ts | 4 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-doc-ingest/src/index.ts | 5 | static-import | @deepseek-ai/dsh-user-approval | yes | public-stable | no |
| packages/dsh-doc-ingest/src/index.ts | 6 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-doc-ingest/tests/registration.spec.ts | 5 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-git-graph/src/client/chips/BranchChip.tsx | 4 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-git-graph/src/client/chips/BranchPopover.tsx | 10 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-git-graph/src/client/chips/BranchPopover.tsx | 11 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-git-graph/src/client/chips/CreateBranchDialog.tsx | 9 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-git-graph/src/client/chips/error-copy.ts | 8 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-git-graph/src/client/graph/GraphDialog.tsx | 8 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-git-graph/src/client/graph/GraphDialog.tsx | 9 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-git-graph/src/client/index.ts | 3 | static-import | @deepseek-ai/dsh-client-connection/client | yes | public-experimental | no |
| packages/dsh-git-graph/src/client/slot-contracts.ts | 1 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | yes |
| packages/dsh-git-graph/src/client/slot-contracts.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | yes |
| packages/dsh-git-graph/src/client/slot-contracts.ts | 3 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | yes |
| packages/dsh-git-graph/src/client/slot-contracts.ts | 4 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | yes |
| packages/dsh-git-graph/src/host/git-service.ts | 14 | static-import | @deepseek-ai/dsh-subprocess | yes | public-stable | no |
| packages/dsh-git-graph/src/host/git-service.ts | 15 | static-import | @deepseek-ai/dsh-subprocess | yes | public-stable | no |
| packages/dsh-git-graph/src/host/routes.ts | 12 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-git-graph/src/index.ts | 16 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-git-graph/src/index.ts | 17 | static-import | @deepseek-ai/dsh-subprocess | yes | public-stable | no |
| packages/dsh-git-graph/src/index.ts | 18 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-git-graph/tests/client.spec.tsx | 13 | static-import | @deepseek-ai/dsh-client-connection/client | yes | public-experimental | no |
| packages/dsh-liangshen/src/index.ts | 21 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | no |
| packages/dsh-liangshen/src/preset-registry.ts | 6 | static-import | @deepseek-ai/dsh-agent-preset-registry | yes | public-stable | no |
| packages/dsh-liangshen/tests/tool-bootstrap.test.ts | 2 | static-import | @deepseek-ai/dsh-system-prompt | no | public-stable | no |
| packages/dsh-live-stats/src/balance-service.ts | 13 | static-import | @deepseek-ai/dsh-credentials | no | public-stable | no |
| packages/dsh-live-stats/src/balance-service.ts | 14 | static-import | @deepseek-ai/dsh-credentials | yes | public-stable | no |
| packages/dsh-live-stats/src/client/LiveStatsSettingsCard.tsx | 7 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-live-stats/src/client/LiveStatsSettingsCard.tsx | 8 | static-import | @deepseek-ai/dsh-client-store | yes | public-stable | no |
| packages/dsh-live-stats/src/client/LiveStatsSettingsCard.tsx | 9 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/TpsLine.tsx | 2 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/TpsLine.tsx | 3 | static-import | @deepseek-ai/dsh-token-meter/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/TpsLine.tsx | 4 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-live-stats/src/client/TpsLine.tsx | 8 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/balance-selection.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/balance-selection.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-model-selection/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/index.ts | 6 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/index.ts | 9 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/index.ts | 10 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/index.ts | 11 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/index.ts | 12 | static-import | @deepseek-ai/dsh-token-meter/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/index.ts | 20 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/index.ts | 21 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/index.ts | 22 | static-import | @deepseek-ai/dsh-client-ui-model-selection/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/client/settings-form.ts | 11 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-live-stats/src/client/settings-form.ts | 12 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/estimator.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-live-stats/src/estimator.ts | 2 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-live-stats/src/index.ts | 2 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-live-stats/src/index.ts | 4 | static-import | @deepseek-ai/dsh-session-projection | yes | public-stable | no |
| packages/dsh-live-stats/src/index.ts | 5 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-live-stats/src/projection.ts | 5 | static-import | @deepseek-ai/dsh-session-projection/types | yes | public-stable | no |
| packages/dsh-live-stats/src/projection.ts | 6 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-live-stats/src/projection.ts | 7 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-live-stats/src/projection.ts | 8 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-live-stats/src/projection.ts | 9 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| packages/dsh-live-stats/src/projection.ts | 10 | static-import | @deepseek-ai/dsh-session-projection | yes | public-stable | no |
| packages/dsh-live-stats/src/projection.ts | 11 | static-import | @deepseek-ai/dsh-token-meter/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/projection.ts | 24 | static-export | @deepseek-ai/dsh-token-meter/client | yes | public-experimental | no |
| packages/dsh-live-stats/src/routes.ts | 10 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-live-stats/tests/estimator.spec.ts | 2 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-live-stats/tests/projection.spec.ts | 6 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-live-stats/tests/projection.spec.ts | 9 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-live-stats/tests/projection.spec.ts | 10 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| packages/dsh-live-stats/tests/projection.spec.ts | 11 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-live-stats/tests/projection.spec.ts | 12 | static-import | @deepseek-ai/dsh-session-projection | no | public-stable | no |
| packages/dsh-live-stats/tests/routes.spec.ts | 4 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-live-stats/tests/tps-line.spec.tsx | 5 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-llm-antigravity/src/client/AcpChatView.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-llm-antigravity/src/client/AcpChatView.tsx | 4 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-llm-antigravity/src/client/AcpComposerControl.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-llm-antigravity/src/client/AcpComposerControl.tsx | 4 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-llm-antigravity/src/client/AcpEnginePicker.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 4 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 5 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 6 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-llm-antigravity/src/core/tool-bridge.ts | 2 | static-import | @deepseek-ai/dsh-llm/types | yes | public-stable | no |
| packages/dsh-llm-antigravity/src/core/transport.ts | 1 | static-import | @deepseek-ai/dsh-llm/types | yes | public-stable | no |
| packages/dsh-llm-antigravity/src/index.ts | 5 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-llm-antigravity/src/index.ts | 7 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-llm-antigravity/src/provider.ts | 1 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-llm-antigravity/src/provider.ts | 2 | static-import | @deepseek-ai/dsh-llm/types | yes | public-stable | no |
| packages/dsh-llm-antigravity/tests/provider.spec.ts | 5 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-llm-antigravity/tests/provider.spec.ts | 6 | static-import | @deepseek-ai/dsh-llm/types | yes | public-stable | no |
| packages/dsh-local-search/src/host/routes.ts | 3 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-local-search/src/host/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-session-title | no | public-stable | yes |
| packages/dsh-local-search/src/host/sdk-adapter.ts | 3 | static-export | @deepseek-ai/dsh-atomic-write | no | public-stable | yes |
| packages/dsh-local-search/src/host/sdk-adapter.ts | 4 | static-export | @deepseek-ai/dsh-home-paths | no | public-stable | yes |
| packages/dsh-local-search/src/host/service.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-local-search/src/host/service.ts | 2 | static-import | @deepseek-ai/dsh-session-query | yes | public-stable | no |
| packages/dsh-local-search/src/host/service.ts | 3 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-local-search/src/host/service.ts | 4 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-local-search/src/host/session-content.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-local-search/src/index.ts | 2 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-local-search/src/index.ts | 3 | static-import | @deepseek-ai/dsh-session-query | yes | public-stable | no |
| packages/dsh-local-search/src/index.ts | 4 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-local-search/src/index.ts | 5 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-local-search/src/index.ts | 6 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-memory/src/client/MemoryActivityPanel.tsx | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-memory/src/client/MemorySettingsCard.tsx | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-memory/src/client/MemorySettingsCard.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-memory/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-memory/src/client/index.ts | 4 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-memory/src/client/index.ts | 5 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-memory/src/client/index.ts | 6 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-memory/src/client/index.ts | 7 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-memory/src/client/index.ts | 8 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-memory/src/client/index.ts | 9 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-memory/src/core/query.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-memory/src/core/query.ts | 2 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-memory/src/index.ts | 2 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-memory/src/index.ts | 3 | static-import | @deepseek-ai/dsh-scope | no | public-stable | no |
| packages/dsh-memory/src/index.ts | 4 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-memory/src/index.ts | 5 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | no |
| packages/dsh-memory/src/index.ts | 6 | static-import | @deepseek-ai/dsh-session-query | yes | public-stable | no |
| packages/dsh-memory/src/index.ts | 7 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-memory/src/index.ts | 10 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-memory/src/index.ts | 11 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | no |
| packages/dsh-memory/src/index.ts | 12 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-memory/src/routes.ts | 4 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-memory/src/store.ts | 3 | static-import | @deepseek-ai/dsh-home-paths | no | public-stable | no |
| packages/dsh-memory/src/store.ts | 4 | static-import | @deepseek-ai/dsh-atomic-write | no | public-stable | no |
| packages/dsh-memory/src/tools.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-memory/src/tools.ts | 2 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-memory/src/tools.ts | 3 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-memory/tests/lock-acquisition.spec.ts | 5 | static-import | @deepseek-ai/dsh-atomic-write | no | public-stable | no |
| packages/dsh-memory/tests/tiered-recall.spec.ts | 5 | static-import | @deepseek-ai/dsh-scope | no | public-stable | no |
| packages/dsh-memory/tests/tiered-recall.spec.ts | 6 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-memory/tests/turn-suggestion.spec.ts | 1 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-mode-switcher/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-mode-switcher/src/client/index.ts | 3 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-mode-switcher/src/client/index.ts | 4 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-mode-switcher/src/client/index.ts | 5 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-mode-switcher/src/client/index.ts | 6 | static-import | @deepseek-ai/dsh-client-ui-workspace/client | yes | public-experimental | no |
| packages/dsh-mode-switcher/src/client/runtime-adapter.ts | 2 | static-import | @deepseek-ai/dsh-api-remotes/client | yes | public-experimental | no |
| packages/dsh-mode-switcher/src/client/runtime-adapter.ts | 3 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-mode-switcher/src/client/runtime-adapter.ts | 4 | static-import | @deepseek-ai/dsh-client-ui-workspace/client | yes | public-experimental | no |
| packages/dsh-mode-switcher/src/client/runtime-adapter.ts | 5 | static-import | @deepseek-ai/dsh-session/types | yes | public-stable | no |
| packages/dsh-model-preferences/src/client/BaiModelAccess.tsx | 2 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-model-preferences/src/client/ModelPreferencesCard.tsx | 3 | static-import | @deepseek-ai/dsh-api-remotes/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/ModelPreferencesCard.tsx | 4 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/ModelPreferencesCard.tsx | 5 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-model-preferences/src/client/ModelSelect.tsx | 2 | static-import | @deepseek-ai/dsh-api-remotes/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/ModelSelect.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-model-selection/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/ModelSelect.tsx | 4 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-model-preferences/src/client/ModelSelect.tsx | 26 | dynamic-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/index.ts | 8 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/index.ts | 10 | static-import | @deepseek-ai/dsh-client-ui-commands/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/index.ts | 11 | static-import | @deepseek-ai/dsh-client-ui-model-selection/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/index.ts | 12 | static-import | @deepseek-ai/dsh-api-remotes/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/index.ts | 13 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/index.ts | 14 | static-import | @deepseek-ai/dsh-client-ui-commands/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/index.ts | 15 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/index.ts | 16 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/index.ts | 17 | static-import | @deepseek-ai/dsh-client-ui-settings-models/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/index.ts | 18 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-model-preferences/src/client/index.ts | 19 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/model-projection.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-model-selection/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/model-projection.ts | 5 | static-import | @deepseek-ai/dsh-client-ui-commands/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/model-projection.ts | 6 | static-import | @deepseek-ai/dsh-api-remotes/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/model-projection.ts | 9 | static-import | @deepseek-ai/dsh-api-session-controller/types | yes | public-stable | no |
| packages/dsh-model-preferences/src/client/model-projection.ts | 10 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/client/persist-config.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | yes |
| packages/dsh-model-preferences/src/core/config.ts | 1 | static-import | @deepseek-ai/dsh-api-remotes/client | yes | public-experimental | no |
| packages/dsh-model-preferences/src/core/config.ts | 6 | static-import | @deepseek-ai/dsh-api-session-controller/types | yes | public-stable | no |
| packages/dsh-model-preferences/src/core/model-selection.ts | 2 | static-import | @deepseek-ai/dsh-api-session-controller/types | yes | public-stable | no |
| packages/dsh-model-preferences/tests/composer-bai-policy.spec.tsx | 4 | static-import | @deepseek-ai/dsh-client-ui-model-selection/client | yes | public-experimental | no |
| packages/dsh-model-preferences/tests/projection.spec.ts | 4 | static-import | @deepseek-ai/dsh-client-ui-model-selection/client | yes | public-experimental | no |
| packages/dsh-particle-theme/src/client/ParticleThemeSettingsCard.tsx | 1 | static-import | @deepseek-ai/dsh-client-store | yes | public-stable | no |
| packages/dsh-particle-theme/src/client/ParticleThemeSettingsCard.tsx | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-particle-theme/src/client/ParticleThemeSettingsCard.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-particle-theme/src/client/controller.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-particle-theme/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-particle-theme/src/client/index.ts | 5 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-particle-theme/src/client/index.ts | 6 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-particle-theme/src/client/index.ts | 7 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-particle-theme/src/client/index.ts | 8 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-particle-theme/src/client/index.ts | 9 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-particle-theme/src/client/settings-form.ts | 11 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-particle-theme/src/client/settings-form.ts | 12 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-particle-theme/tests/controller.spec.ts | 3 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-particle-theme/tests/settings-card.spec.ts | 10 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-personal-prompt/src/client/PersonalPromptCard.tsx | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-personal-prompt/src/client/PersonalPromptCard.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-personal-prompt/src/client/index.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-personal-prompt/src/client/index.ts | 4 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-personal-prompt/src/client/index.ts | 5 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-personal-prompt/src/client/index.ts | 6 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-personal-prompt/src/client/index.ts | 7 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-personal-prompt/src/client/index.ts | 8 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-personal-prompt/src/client/persist-config.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | yes |
| packages/dsh-personal-prompt/src/index.ts | 2 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-personal-prompt/src/index.ts | 3 | static-import | @deepseek-ai/dsh-scope | no | public-stable | no |
| packages/dsh-personal-prompt/src/index.ts | 4 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-personal-prompt/src/index.ts | 5 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-personal-prompt/src/index.ts | 8 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | no |
| packages/dsh-personal-prompt/tests/host-plugin.spec.ts | 2 | static-import | @deepseek-ai/dsh-scope | no | public-stable | no |
| packages/dsh-personal-prompt/tests/official-assembly.spec.ts | 3 | static-import | @deepseek-ai/dsh-session-projection | no | public-stable | no |
| packages/dsh-personal-prompt/tests/official-assembly.spec.ts | 4 | static-import | @deepseek-ai/dsh-system-prompt | no | public-stable | no |
| packages/dsh-personal-prompt/tests/official-assembly.spec.ts | 5 | static-import | @deepseek-ai/dsh-scope | no | public-stable | no |
| packages/dsh-personal-prompt/tests/official-assembly.spec.ts | 6 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-pet/src/client/PetDockEntry.tsx | 13 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-pet/src/client/PetSettingsCard.tsx | 7 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-pet/src/client/PetSettingsCard.tsx | 8 | static-import | @deepseek-ai/dsh-client-store | yes | public-stable | no |
| packages/dsh-pet/src/client/PetSettingsCard.tsx | 9 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-pet/src/client/WhalePet.tsx | 14 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-pet/src/client/index.ts | 14 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-pet/src/client/index.ts | 18 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-pet/src/client/index.ts | 20 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-pet/src/client/index.ts | 21 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-pet/src/client/index.ts | 22 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-pet/src/client/index.ts | 23 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-pet/src/client/pet-store.ts | 9 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-pet/src/client/pet-store.ts | 10 | static-import | @deepseek-ai/dsh-client-store | yes | public-stable | no |
| packages/dsh-pet/src/client/settings-form.ts | 11 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-pet/src/client/settings-form.ts | 12 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-pet/src/event-projection.ts | 9 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-pet/src/event-projection.ts | 10 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | no |
| packages/dsh-pet/src/index.ts | 11 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-pet/src/index.ts | 12 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-pet/src/routes.ts | 14 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-pet/src/service.ts | 12 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | no |
| packages/dsh-pet/src/service.ts | 13 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-pet/tests/service-enabled.spec.ts | 6 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | no |
| packages/dsh-pet/tests/service-enabled.spec.ts | 7 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-pet/tests/service-enabled.spec.ts | 8 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-privacy-shield/src/host/outbound-dlp.ts | 3 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-privacy-shield/src/host/sdk-adapter.ts | 2 | static-export | @deepseek-ai/dsh-host-webserver | yes | public-stable | yes |
| packages/dsh-privacy-shield/src/host/sdk-adapter.ts | 3 | static-export | @deepseek-ai/dsh-agent | yes | public-stable | yes |
| packages/dsh-privacy-shield/src/host/sdk-adapter.ts | 4 | static-export | @deepseek-ai/dsh-scope | no | public-stable | yes |
| packages/dsh-privacy-shield/src/host/sdk-adapter.ts | 5 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | yes |
| packages/dsh-privacy-shield/src/host/sdk-adapter.ts | 6 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | yes |
| packages/dsh-privacy-shield/src/host/sdk-adapter.ts | 7 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | yes |
| packages/dsh-privacy-shield/src/host/sdk-adapter.ts | 8 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | yes |
| packages/dsh-privacy-shield/src/host/sdk-adapter.ts | 9 | static-import | @deepseek-ai/dsh-user-approval | yes | public-stable | yes |
| packages/dsh-privacy-shield/tests/outbound-dlp.spec.ts | 3 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-release-plugin-adapter/src/client/adapter.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-release-plugin-adapter/src/client/adapter.tsx | 4 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-release-plugin-adapter/src/client/adapter.tsx | 5 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-release-plugin-adapter/src/client/adapter.tsx | 6 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-release-plugin-adapter/src/client/adapter.tsx | 7 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-release-plugin-adapter/src/index.ts | 2 | static-import | @deepseek-ai/dsh-client-connection | yes | public-stable | no |
| packages/dsh-release-plugin-adapter/src/index.ts | 3 | static-import | @deepseek-ai/dsh-client-connection | yes | public-stable | no |
| packages/dsh-release-plugin-adapter/tests/route.spec.ts | 2 | static-import | @deepseek-ai/dsh-client-connection | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/client/FooterRemoteEntry.tsx | 11 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/client/PairFailedNotice.tsx | 8 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/client/RemoteEntry.tsx | 12 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/client/RemoteEntry.tsx | 13 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/RemoteEntry.tsx | 14 | static-import | @deepseek-ai/dsh-client-ui-session/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/RemoteEntry.tsx | 15 | static-import | @deepseek-ai/dsh-api-workspace-controller/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/RemotePanel.tsx | 10 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-remote-web-ui/src/client/RemotePanel.tsx | 13 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/client/RemoteSettingsCard.tsx | 7 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/client/RemoteSettingsCard.tsx | 8 | static-import | @deepseek-ai/dsh-client-store | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/client/RemoteSettingsCard.tsx | 9 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/UpdateEntry.tsx | 10 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/client/UpdateEntry.tsx | 11 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-remote-web-ui/src/client/UpdatePanel.tsx | 7 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/client/UpdatePanel.tsx | 9 | static-import | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | no |
| packages/dsh-remote-web-ui/src/client/deep-link.ts | 14 | static-import | @deepseek-ai/dsh-api-workspace-controller/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/deep-link.ts | 15 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/deep-link.ts | 16 | static-import | @deepseek-ai/dsh-api-workspace-controller/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/deep-link.ts | 17 | static-import | @deepseek-ai/dsh-client-ui-workspace/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/index.ts | 12 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/index.ts | 17 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/index.ts | 22 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/index.ts | 23 | static-import | @deepseek-ai/dsh-client-ui-sidebar/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/index.ts | 24 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/index.ts | 25 | static-import | @deepseek-ai/dsh-client-connection/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/index.ts | 26 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/index.ts | 27 | static-import | @deepseek-ai/dsh-api-workspace-controller/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/index.ts | 28 | static-import | @deepseek-ai/dsh-client-ui-workspace/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/settings-form.ts | 11 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-remote-web-ui/src/client/settings-form.ts | 12 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/src/client/slot-contracts.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | yes |
| packages/dsh-remote-web-ui/src/client/slot-contracts.ts | 2 | static-export | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | yes |
| packages/dsh-remote-web-ui/src/client/slot-contracts.ts | 3 | static-export | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | yes |
| packages/dsh-remote-web-ui/src/host-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-api-session-controller/types | yes | public-stable | yes |
| packages/dsh-remote-web-ui/src/host-sdk-adapter.ts | 2 | static-export | @deepseek-ai/dsh-host-webserver | yes | public-stable | yes |
| packages/dsh-remote-web-ui/src/host-sdk-adapter.ts | 3 | static-export | @deepseek-ai/dsh-llm | no | public-stable | yes |
| packages/dsh-remote-web-ui/src/index.ts | 15 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/index.ts | 17 | static-import | @deepseek-ai/dsh-api-gateway | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/index.ts | 18 | static-import | @deepseek-ai/dsh-client-connection | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/index.ts | 19 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/mobile-api-secure.ts | 9 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/mobile-contract.ts | 3 | static-import | @deepseek-ai/dsh-api-session-controller/types | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/mobile-contract.ts | 11 | static-import | @deepseek-ai/dsh-api-workspace-controller/types | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/mobile-gateway.ts | 3 | static-import | @deepseek-ai/dsh-api-gateway | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/mobile-gateway.ts | 4 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-remote-web-ui/src/mobile-gateway.ts | 9 | static-import | @deepseek-ai/dsh-api-session-controller/types | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/mobile-gateway.ts | 21 | static-import | @deepseek-ai/dsh-api-workspace-controller/types | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/mobile-routes.ts | 15 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/mobile/model-selection.ts | 2 | static-import | @deepseek-ai/dsh-api-session-controller/types | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/register-routes.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/routes.ts | 12 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/src/startup.ts | 13 | static-import | @deepseek-ai/dsh-cmdline | no | public-stable | no |
| packages/dsh-remote-web-ui/src/tunnel.ts | 18 | static-import | @deepseek-ai/dsh-home-paths | no | public-stable | no |
| packages/dsh-remote-web-ui/src/update-routes.ts | 9 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/tests/host-route-ownership.spec.ts | 6 | static-import | @deepseek-ai/dsh-client-connection | no | public-stable | no |
| packages/dsh-remote-web-ui/tests/host-route-ownership.spec.ts | 7 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/tests/mobile-api.spec.ts | 10 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/tests/mobile-gateway-peer.spec.ts | 2 | static-import | @deepseek-ai/dsh-client-connection | no | public-stable | no |
| packages/dsh-remote-web-ui/tests/mobile-gateway-peer.spec.ts | 3 | static-import | @deepseek-ai/dsh-api-gateway | yes | public-stable | no |
| packages/dsh-remote-web-ui/tests/mobile-gateway-projections.spec.ts | 1 | static-import | @deepseek-ai/dsh-api-gateway | yes | public-stable | no |
| packages/dsh-remote-web-ui/tests/mobile-isolation.spec.ts | 5 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/tests/mobile-routes.spec.ts | 5 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/tests/register-routes.spec.ts | 1 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-remote-web-ui/tests/remote-entry.spec.tsx | 5 | static-import | @deepseek-ai/dsh-api-workspace-controller/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/tests/remote-entry.spec.tsx | 6 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-remote-web-ui/tests/remote-entry.spec.tsx | 7 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-remote-web-ui/tests/routes.spec.ts | 6 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-ssh/src/client/index.ts | 15 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-ssh/src/client/index.ts | 17 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-ssh/src/client/index.ts | 18 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-ssh/src/index.ts | 12 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-ssh/src/index.ts | 14 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-ssh/src/index.ts | 15 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | no |
| packages/dsh-ssh/src/index.ts | 16 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-ssh/src/routes.ts | 20 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-ssh/src/tools.ts | 7 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-ssh/src/tools.ts | 8 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-ssh/tests/tools.test.ts | 8 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-ssh/tests/tools.test.ts | 9 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-task-board/src/client/TaskBoardSettingsCard.tsx | 8 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-task-board/src/client/TaskBoardSettingsCard.tsx | 9 | static-import | @deepseek-ai/dsh-client-store | yes | public-stable | no |
| packages/dsh-task-board/src/client/TaskBoardSettingsCard.tsx | 10 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-task-board/src/client/index.ts | 12 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-task-board/src/client/index.ts | 13 | static-import | @deepseek-ai/dsh-client-ui-workspace/client | yes | public-experimental | no |
| packages/dsh-task-board/src/client/index.ts | 14 | static-import | @deepseek-ai/dsh-api-workspace-controller/client | yes | public-experimental | no |
| packages/dsh-task-board/src/client/index.ts | 15 | static-import | @deepseek-ai/dsh-session/types | yes | public-stable | no |
| packages/dsh-task-board/src/client/index.ts | 16 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-task-board/src/client/index.ts | 19 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-task-board/src/client/index.ts | 20 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-task-board/src/client/index.ts | 23 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-task-board/src/client/index.ts | 25 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-task-board/src/client/main-session.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-task-board/src/client/main-session.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-session/client | yes | public-experimental | no |
| packages/dsh-task-board/src/client/main-session.ts | 3 | static-import | @deepseek-ai/dsh-session/types | yes | public-stable | no |
| packages/dsh-task-board/src/client/settings-form.ts | 11 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-task-board/src/client/settings-form.ts | 12 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-task-board/src/host/routes.ts | 5 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-task-board/src/host/v3-routes.ts | 4 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-task-board/src/index.ts | 18 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-task-board/src/index.ts | 20 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-task-board/src/index.ts | 21 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | no |
| packages/dsh-tool-describe-image/src/attach-routes.ts | 18 | static-import | @deepseek-ai/dsh-attachment | yes | public-stable | no |
| packages/dsh-tool-describe-image/src/client/DescribeImageSettingsCard.tsx | 11 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-tool-describe-image/src/client/DescribeImageSettingsCard.tsx | 12 | static-import | @deepseek-ai/dsh-client-store | yes | public-stable | no |
| packages/dsh-tool-describe-image/src/client/DescribeImageSettingsCard.tsx | 13 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-tool-describe-image/src/client/index.ts | 16 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-tool-describe-image/src/client/index.ts | 18 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-tool-describe-image/src/client/index.ts | 19 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-tool-describe-image/src/client/index.ts | 20 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-tool-describe-image/src/client/index.ts | 21 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-tool-describe-image/src/client/index.ts | 22 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-tool-describe-image/src/client/settings-form.ts | 11 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-tool-describe-image/src/client/settings-form.ts | 12 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-tool-describe-image/src/config-resolve.ts | 12 | static-import | @deepseek-ai/dsh-credentials | no | public-stable | no |
| packages/dsh-tool-describe-image/src/config-resolve.ts | 13 | static-import | @deepseek-ai/dsh-credentials | yes | public-stable | no |
| packages/dsh-tool-describe-image/src/config-resolve.ts | 14 | static-import | @deepseek-ai/dsh-launch-environment | no | public-stable | no |
| packages/dsh-tool-describe-image/src/index.ts | 18 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-tool-describe-image/src/index.ts | 19 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-tool-describe-image/src/index.ts | 20 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-tool-describe-image/src/model-capability.ts | 3 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | yes |
| packages/dsh-tool-describe-image/src/model-capability.ts | 4 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | yes |
| packages/dsh-tool-describe-image/src/vision-client.ts | 13 | static-import | @deepseek-ai/dsh-attachment | yes | public-stable | no |
| packages/dsh-tool-describe-image/tests/attach-routes.spec.ts | 10 | static-import | @deepseek-ai/dsh-attachment | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/attach-routes.spec.ts | 11 | static-import | @deepseek-ai/dsh-attachment | yes | public-stable | no |
| packages/dsh-tool-describe-image/tests/loader-composition.spec.ts | 13 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/loader-composition.spec.ts | 14 | static-import | @deepseek-ai/dsh-agent | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/loader-composition.spec.ts | 15 | static-import | @deepseek-ai/dsh-session-projection | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/loader-composition.spec.ts | 16 | static-import | @deepseek-ai/dsh-system-prompt | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/loader-composition.spec.ts | 17 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/loader-composition.spec.ts | 18 | static-import | @deepseek-ai/dsh-tool-executor-native | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/settings.spec.ts | 9 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/settings.spec.ts | 10 | static-import | @deepseek-ai/dsh-session-projection | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/settings.spec.ts | 11 | static-import | @deepseek-ai/dsh-system-prompt | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/settings.spec.ts | 12 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/settings.spec.ts | 13 | static-import | @deepseek-ai/dsh-tool-executor-native | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/tool.spec.ts | 6 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/tool.spec.ts | 7 | static-import | @deepseek-ai/dsh-attachment | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/tool.spec.ts | 8 | static-import | @deepseek-ai/dsh-attachment | yes | public-stable | no |
| packages/dsh-tool-describe-image/tests/tool.spec.ts | 9 | static-import | @deepseek-ai/dsh-credentials | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/tool.spec.ts | 10 | static-import | @deepseek-ai/dsh-credentials | yes | public-stable | no |
| packages/dsh-tool-describe-image/tests/tool.spec.ts | 19 | static-import | @deepseek-ai/dsh-session-projection | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/tool.spec.ts | 20 | static-import | @deepseek-ai/dsh-system-prompt | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/tool.spec.ts | 21 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/tool.spec.ts | 22 | static-import | @deepseek-ai/dsh-tool-executor-native | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/vision-cache.spec.ts | 8 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/vision-cache.spec.ts | 9 | static-import | @deepseek-ai/dsh-session-projection | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/vision-cache.spec.ts | 10 | static-import | @deepseek-ai/dsh-system-prompt | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/vision-cache.spec.ts | 11 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-tool-describe-image/tests/vision-cache.spec.ts | 12 | static-import | @deepseek-ai/dsh-tool-executor-native | no | public-stable | no |
| packages/dsh-user-scope/src/index.ts | 3 | static-import | @deepseek-ai/dsh-session | yes | public-stable | no |
| packages/dsh-user-scope/src/index.ts | 4 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-user-scope/src/store.ts | 3 | static-import | @deepseek-ai/dsh-home-paths | no | public-stable | no |
| packages/dsh-user-scope/src/store.ts | 4 | static-import | @deepseek-ai/dsh-atomic-write | no | public-stable | no |
| packages/dsh-user-scope/tests/lifecycle.spec.ts | 5 | static-import | @deepseek-ai/dsh-session | no | public-stable | no |
| packages/dsh-user-scope/tests/lifecycle.spec.ts | 6 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | no |
| packages/dsh-utility-kit/src/sdk-adapter.ts | 1 | static-import | @deepseek-ai/dsh-sandbox-policy | yes | public-stable | yes |
| packages/dsh-utility-kit/src/sdk-adapter.ts | 2 | static-import | @deepseek-ai/dsh-session | yes | public-stable | yes |
| packages/dsh-utility-kit/src/sdk-adapter.ts | 3 | static-import | @deepseek-ai/dsh-workspace | yes | public-stable | yes |
| packages/dsh-utility-kit/src/sdk-adapter.ts | 6 | static-export | @deepseek-ai/dsh-attachment | yes | public-stable | yes |
| packages/dsh-utility-kit/src/sdk-adapter.ts | 7 | static-export | @deepseek-ai/dsh-tools | yes | public-stable | yes |
| packages/dsh-value-mode/src/client/ModelPicker.tsx | 3 | static-import | @deepseek-ai/dsh-api-remotes/client | yes | public-experimental | no |
| packages/dsh-value-mode/src/client/index.ts | 9 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-value-mode/src/client/index.ts | 11 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-value-mode/src/client/index.ts | 12 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-value-mode/src/client/index.ts | 13 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-value-mode/src/client/index.ts | 14 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-value-mode/src/client/index.ts | 15 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-value-mode/src/client/model-catalog.ts | 2 | static-import | @deepseek-ai/dsh-api-remotes/client | yes | public-experimental | no |
| packages/dsh-value-mode/src/client/model-catalog.ts | 3 | static-import | @deepseek-ai/dsh-client-connection/client | yes | public-experimental | no |
| packages/dsh-value-mode/src/client/settings-write.ts | 1 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-value-mode/src/core/expert.ts | 2 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-value-mode/src/core/expert.ts | 3 | static-import | @deepseek-ai/dsh-llm | no | public-stable | no |
| packages/dsh-value-mode/src/core/model-selection.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-value-mode/src/core/routed-call.ts | 1 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-value-mode/src/core/session-controls.ts | 2 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-value-mode/src/core/session-controls.ts | 3 | static-import | @deepseek-ai/dsh-tools | no | public-stable | no |
| packages/dsh-value-mode/src/index.ts | 14 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-value-mode/src/index.ts | 15 | static-import | @deepseek-ai/dsh-system-prompt | yes | public-stable | no |
| packages/dsh-value-mode/src/index.ts | 16 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-value-mode/src/index.ts | 17 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-value-mode/src/index.ts | 18 | static-import | @deepseek-ai/dsh-agent | yes | public-stable | no |
| packages/dsh-value-mode/src/preset-registry.ts | 6 | static-import | @deepseek-ai/dsh-agent-preset-registry | yes | public-stable | no |
| packages/dsh-value-mode/tests/routing.spec.ts | 5 | static-import | @deepseek-ai/dsh-llm | yes | public-stable | no |
| packages/dsh-value-mode/tests/session-controls.spec.ts | 2 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/bridge.ts | 17 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/bridge.ts | 18 | static-import | @deepseek-ai/dsh-settings | no | public-stable | no |
| packages/dsh-web-ui-settings/src/bridge.ts | 19 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/chatgpt-auth-routes.ts | 2 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | yes |
| packages/dsh-web-ui-settings/src/chatgpt-auth.ts | 1 | static-import | @deepseek-ai/dsh-authorization | yes | public-stable | yes |
| packages/dsh-web-ui-settings/src/chatgpt-auth.ts | 7 | static-import | @deepseek-ai/dsh-credentials | no | public-stable | yes |
| packages/dsh-web-ui-settings/src/client/CommunityPluginsSettingsCard.tsx | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/DockPluginOptions.tsx | 2 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/client/DockSettingsPage.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/client/ProjectDialog.tsx | 3 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/ProjectDialog.tsx | 4 | static-import | @deepseek-ai/dsh-api-workspace-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/ProjectDialog.tsx | 5 | static-import | @deepseek-ai/dsh-client-ui-workspace/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/RelayOnboardingCard.tsx | 2 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/client/WebUIPluginsCard.tsx | 8 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/client/compat-settings-scope.ts | 20 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/compat-settings-scope.ts | 21 | static-import | @deepseek-ai/dsh-api-remotes/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/compat-settings-scope.ts | 22 | static-import | @deepseek-ai/dsh-api-remotes/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/compat-settings-scope.ts | 23 | static-import | @deepseek-ai/dsh-client-connection/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/compat-settings-scope.ts | 24 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-web-ui-settings/src/client/compat-settings-scope.ts | 25 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/desktop-extension-dock.tsx | 10 | static-import | @deepseek-ai/dsh-client-ui-plugin-market/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/desktop-preset-navigation.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | yes |
| packages/dsh-web-ui-settings/src/client/dock-slot-mirror.tsx | 2 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/client/dock-slot-mirror.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/index.ts | 11 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/index.ts | 14 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/index.ts | 16 | static-import | @deepseek-ai/dsh-client-ui-settings-models/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/index.ts | 17 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/index.ts | 18 | static-import | @deepseek-ai/dsh-client-ui-model-selection/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/index.ts | 19 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/client/relay-auth-failures.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/relay-error-fallback.tsx | 3 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/relay-send-guard.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/relay-send-guard.ts | 2 | static-import | @deepseek-ai/dsh-api-session-controller/types | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/client/relay-send-guard.ts | 3 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/remote-access-plugin-row.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/client/remote-access-plugin-row.ts | 3 | static-import | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 4 | static-export | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 5 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 6 | static-import | @deepseek-ai/dsh-client-ui-workspace/client | yes | public-experimental | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 7 | static-export | @deepseek-ai/dsh-client-connection/client | yes | public-experimental | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 8 | static-export | @deepseek-ai/dsh-client-store | yes | public-stable | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 9 | static-export | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 10 | static-export | @deepseek-ai/dsh-client-ui-renderer/client | yes | public-experimental | yes |
| packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 13 | static-export | @deepseek-ai/dsh-client-ui-primitives | no | public-stable | yes |
| packages/dsh-web-ui-settings/src/client/successful-conversations.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/client/work-mode/OfficeAppsComposerBar.tsx | 3 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/src/custom-provider-key-sdk-adapter.ts | 2 | static-import | @deepseek-ai/dsh-credentials | no | public-stable | yes |
| packages/dsh-web-ui-settings/src/custom-provider-key-sdk-adapter.ts | 3 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | yes |
| packages/dsh-web-ui-settings/src/index.ts | 17 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/index.ts | 18 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/index.ts | 19 | static-import | @deepseek-ai/dsh-cmdline | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/relay-default-on-ready.ts | 1 | static-import | @deepseek-ai/dsh-cmdline | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/relay-routes.ts | 13 | static-import | @deepseek-ai/dsh-credentials | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/relay-routes.ts | 14 | static-import | @deepseek-ai/dsh-credentials | no | public-stable | no |
| packages/dsh-web-ui-settings/src/relay-routes.ts | 15 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-web-ui-settings/src/relay-routes.ts | 16 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/dsh-web-ui-settings/tests/bridge.spec.ts | 9 | static-import | @deepseek-ai/dsh-settings | no | public-stable | no |
| packages/dsh-web-ui-settings/tests/bridge.spec.ts | 10 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-web-ui-settings/tests/community-settings.spec.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/tests/compat-scope.spec.ts | 12 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/tests/compat-scope.spec.ts | 49 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-web-ui-settings/tests/dock-plugin-options.spec.tsx | 4 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/dsh-web-ui-settings/tests/dock-slot-mirror.spec.tsx | 3 | static-import | @deepseek-ai/dsh-client-ui-slots | no | public-stable | no |
| packages/dsh-web-ui-settings/tests/dock-slot-mirror.spec.tsx | 4 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| packages/dsh-web-ui-settings/tests/relay-auth-failures.spec.ts | 2 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/tests/relay-error-fallback.spec.tsx | 2 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/tests/relay-routes.spec.ts | 5 | static-import | @deepseek-ai/dsh-credentials | no | public-stable | no |
| packages/dsh-web-ui-settings/tests/relay-routes.spec.ts | 6 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/dsh-web-ui-settings/tests/relay-send-guard.spec.ts | 2 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/tests/relay-send-guard.spec.ts | 3 | static-import | @deepseek-ai/dsh-client-ui-conversation/client | yes | public-experimental | no |
| packages/dsh-web-ui-settings/tests/settings-sdk-adapter.ts | 1 | static-export | @deepseek-ai/dsh-client-ui-slots | no | public-stable | yes |
| packages/dsh-web-ui-settings/tests/settings-sdk-adapter.ts | 4 | static-export | @deepseek-ai/dsh-api-session-controller/src/client/contract/events.ts | no | private-high-risk | yes |
| packages/dsh-web-ui-settings/tests/settings-sdk-adapter.ts | 5 | static-export | @deepseek-ai/dsh-client-store | no | public-stable | yes |
| packages/dsh-web-ui-settings/tests/successful-conversations.spec.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/client | yes | public-experimental | no |
| packages/nbfast/src/host/tool-registry.ts | 3 | static-import | @deepseek-ai/dsh-tools | yes | public-stable | no |
| packages/skins/skin-center/src/client/SkinCenter.tsx | 12 | static-import | @deepseek-ai/dsh-client-ui-slots | yes | public-stable | no |
| packages/skins/skin-center/src/client/SkinCenter.tsx | 13 | static-import | @deepseek-ai/dsh-client-ui-theme/client | yes | public-experimental | no |
| packages/skins/skin-center/src/client/background.ts | 16 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/skins/skin-center/src/client/index.ts | 11 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/skins/skin-center/src/client/index.ts | 14 | static-import | @deepseek-ai/dsh-client-ui-theme/client | yes | public-experimental | no |
| packages/skins/skin-center/src/client/index.ts | 16 | static-import | @deepseek-ai/dsh-client-locale/client | yes | public-experimental | no |
| packages/skins/skin-center/src/client/index.ts | 18 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| packages/skins/skin-center/src/index.ts | 12 | static-import | @deepseek-ai/dsh-settings | yes | public-stable | no |
| packages/skins/skin-center/src/index.ts | 15 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/skins/skin-center/src/routes.ts | 24 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/skins/skin-center/tests/routes.spec.ts | 11 | static-import | @deepseek-ai/dsh-host-webserver | yes | public-stable | no |
| packages/skins/ths/src/client/index.ts | 13 | static-import | @deepseek-ai/dsh-client-connection/client | yes | public-experimental | no |
| packages/skins/trading/src/client/index.ts | 23 | static-import | @deepseek-ai/dsh-client-connection/client | yes | public-experimental | no |
| packages/skins/trading/src/client/quotes.ts | 22 | static-import | @deepseek-ai/dsh-client-connection/client | yes | public-experimental | no |
| shared/client/model-selection.ts | 1 | static-import | @deepseek-ai/dsh-api-session-controller/types | yes | public-stable | no |
| shared/client/settings/settings-form.ts | 10 | static-import | @deepseek-ai/dsh-client-store | no | public-stable | no |
| shared/client/settings/settings-form.ts | 11 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |
| shared/host/presets/preset-registry.ts | 5 | static-import | @deepseek-ai/dsh-agent-preset-registry | yes | public-stable | yes |
| shared/tests/settings-form.spec.ts | 2 | static-import | @deepseek-ai/dsh-client-ui-settings/client | yes | public-experimental | no |

## Slot, Host service, Profile/Home, Workspace, Session, and Runtime lifecycle seams

| Category | File | Line | Operation or identity |
| --- | --- | ---: | --- |
| host-service | apps/dsh-desktop/scripts/history-host-probe.mjs | 66 | string |
| host-service | apps/dsh-desktop/scripts/release-plugins-host-fixture.mjs | 6 | localhost |
| host-service | apps/dsh-desktop/scripts/sidebar-ledger-diagnostic-fixture.mjs | 92 | buffered |
| host-service | apps/dsh-desktop/scripts/skill-market-probe-fixture.mjs | 19 | loader |
| host-service | apps/dsh-desktop/scripts/skill-market-probe-fixture.mjs | 48 | exact |
| host-service | apps/dsh-desktop/scripts/workspace-state-probe-fixture.mjs | 15 | exact |
| host-service | apps/dsh-desktop/src/runtime-browser-component.mjs | 8 | browser |
| host-service | apps/dsh-desktop/src/runtime-provider.mjs | 283 | host-service.register |
| host-service | apps/dsh-desktop/src/runtime-subagent-list-compat.mjs | 7 | loader |
| host-service | apps/dsh-desktop/test/runtime-provider.test.mjs | 176 | task-board |
| host-service | packages/dsh-agent-inbox/src/client/Panel.tsx | 464 | agent-inbox |
| host-service | packages/dsh-agent-inbox/src/index.ts | 20 | sessions |
| host-service | packages/dsh-aionui-panel/src/client/index.ts | 48 | locale |
| host-service | packages/dsh-aionui-panel/src/index.ts | 29 | subprocess |
| host-service | packages/dsh-chat-artifacts/src/client/index.ts | 41 | sessions |
| host-service | packages/dsh-chat-artifacts/src/index.ts | 78 | object |
| host-service | packages/dsh-checkpoints/src/client/index.ts | 33 | locale |
| host-service | packages/dsh-checkpoints/src/index.ts | 15 | sessions |
| host-service | packages/dsh-council/src/client/index.ts | 6 | conversation.chat.commandview |
| host-service | packages/dsh-council/src/index.ts | 8 | llm |
| host-service | packages/dsh-data-location/src/client/Panel.tsx | 239 | data-location |
| host-service | packages/dsh-desktop-client-hmr/src/client/index.ts | 6 | modules |
| host-service | packages/dsh-desktop-client-hmr/src/index.ts | 13 | connection.authentication |
| host-service | packages/dsh-desktop-compat/src/index.ts | 43 | sessions |
| host-service | packages/dsh-doc-ingest/src/client/index.ts | 5 | locale |
| host-service | packages/dsh-git-graph/src/client/index.ts | 18 | workspace-unknown |
| host-service | packages/dsh-git-graph/src/index.ts | 27 | subprocess |
| host-service | packages/dsh-git-graph/src/invariant.ts | 16 | invariants |
| host-service | packages/dsh-im-hub/src/client/index.ts | 9 | im-hub |
| host-service | packages/dsh-liangshen/presets/liangshen/tool-bootstrap.mjs | 34 | tools |
| host-service | packages/dsh-live-stats/src/client/index.ts | 69 | remote |
| host-service | packages/dsh-live-stats/src/index.ts | 19 | live-stats |
| host-service | packages/dsh-live-stats/src/invariant.ts | 14 | invariants |
| host-service | packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 427 | locale |
| host-service | packages/dsh-llm-antigravity/src/index.ts | 33 | stream-json |
| host-service | packages/dsh-memory/src/client/index.ts | 55 | locale |
| host-service | packages/dsh-memory/src/index.ts | 40 | tools |
| host-service | packages/dsh-mode-switcher/src/client/index.ts | 11 | conversation |
| host-service | packages/dsh-model-preferences/src/client/index.ts | 84 | sessions |
| host-service | packages/dsh-model-preferences/src/index.ts | 7 | settings |
| host-service | packages/dsh-particle-theme/src/client/index.ts | 33 | object |
| host-service | packages/dsh-personal-prompt/src/client/index.ts | 36 | locale |
| host-service | packages/dsh-personal-prompt/src/index.ts | 23 | sessions |
| host-service | packages/dsh-pet/src/client/index.ts | 76 | remote |
| host-service | packages/dsh-privacy-shield/src/client/index.ts | 34 | privacy-shield |
| host-service | packages/dsh-release-plugin-adapter/src/client/adapter.tsx | 54 | locale |
| host-service | packages/dsh-release-plugin-adapter/src/index.ts | 7 | connection |
| host-service | packages/dsh-remote-web-ui/src/client/index.ts | 102 | workspaces |
| host-service | packages/dsh-remote-web-ui/src/index.ts | 67 | connection |
| host-service | packages/dsh-remote-web-ui/src/invariant.ts | 14 | invariants |
| host-service | packages/dsh-ssh/src/client/index.ts | 36 | locale |
| host-service | packages/dsh-ssh/src/index.ts | 27 | tools |
| host-service | packages/dsh-task-board/src/client/index.ts | 88 | remote |
| host-service | packages/dsh-tool-describe-image/src/client/index.ts | 66 | locale |
| host-service | packages/dsh-tool-describe-image/src/index.ts | 29 | tools |
| host-service | packages/dsh-value-mode/src/client/index.ts | 59 | remote.session |
| host-service | packages/dsh-value-mode/src/index.ts | 48 | llm |
| host-service | packages/dsh-web-ui-settings/src/client/index.ts | 117 | remote |
| host-service | packages/dsh-win-control/src/client/index.ts | 11 | win-control |
| host-service | packages/nbfast/src/client/index.ts | 11 | fast-ops |
| host-service | packages/skins/skin-center/src/client/index.ts | 66 | remote |
| profile-home | apps/dsh-desktop/scripts/bai-host-probe.mjs | 15 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/capture-all-surfaces.mjs | 158 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/capture-qqbot-qr-3.3.0.mjs | 12 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/capture-startup.mjs | 41 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/diagnose-model-menu-3.3.0-v2.mjs | 17 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/diagnose-model-menu-3.3.0-v3.mjs | 13 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/diagnose-model-menu-3.3.0-v4.mjs | 12 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/diagnose-model-menu-3.3.0.mjs | 20 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/diagnose-qqbot-surface-3.3.0-v2.mjs | 12 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/diagnose-qqbot-surface-3.3.0.mjs | 12 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/diagnose-star-burst-3.3.0.mjs | 12 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/direct-start-matrix-runner.mjs | 116 | profileDir |
| profile-home | apps/dsh-desktop/scripts/direct-start-matrix-runner.mjs | 118 | profileDir |
| profile-home | apps/dsh-desktop/scripts/direct-start-matrix-runner.mjs | 121 | profileDir |
| profile-home | apps/dsh-desktop/scripts/direct-start-matrix-runner.mjs | 152 | profileDir |
| profile-home | apps/dsh-desktop/scripts/direct-start-matrix-runner.mjs | 154 | profileDir |
| profile-home | apps/dsh-desktop/scripts/direct-start-matrix-runner.mjs | 156 | profileDir |
| profile-home | apps/dsh-desktop/scripts/direct-start-matrix-runner.mjs | 157 | profileDir |
| profile-home | apps/dsh-desktop/scripts/direct-start-matrix-runner.mjs | 158 | profileDir |
| profile-home | apps/dsh-desktop/scripts/direct-start-matrix-runner.mjs | 161 | profileDir |
| profile-home | apps/dsh-desktop/scripts/direct-start-matrix-runner.mjs | 185 | profileDir |
| profile-home | apps/dsh-desktop/scripts/direct-start-matrix-runner.mjs | 226 | profileDir |
| profile-home | apps/dsh-desktop/scripts/history-host-probe.mjs | 70 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/installed-update-download-fixture.mjs | 81 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/installed-upgrade-state-fixture.mjs | 222 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/measure-packaged-memory.mjs | 95 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/measure-profile.mjs | 6 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/measure-profile.mjs | 6 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/measure-profile.mjs | 35 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/measure-profile.mjs | 38 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/measure-profile.mjs | 43 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/measure-profile.mjs | 44 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/measure-profile.mjs | 50 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/measure-session-startup.mjs | 187 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/measure-startup-fps.mjs | 23 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/packaged-smoke-runner.mjs | 226 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/preset-deep-link-runner.mjs | 67 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/preset-deep-link-runner.mjs | 95 | profileDir |
| profile-home | apps/dsh-desktop/scripts/preset-deep-link-runner.mjs | 102 | profileDir |
| profile-home | apps/dsh-desktop/scripts/preset-deep-link-runner.mjs | 102 | profileDir |
| profile-home | apps/dsh-desktop/scripts/preset-deep-link-runner.mjs | 104 | profileDir |
| profile-home | apps/dsh-desktop/scripts/preset-deep-link-runner.mjs | 110 | profileDir |
| profile-home | apps/dsh-desktop/scripts/release-plugins-host-fixture.mjs | 43 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/release-plugins-host-fixture.mjs | 63 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/sidebar-ledger-diagnostic-fixture.mjs | 3 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/sidebar-ledger-diagnostic-fixture.mjs | 83 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/skill-market-probe-fixture.mjs | 3 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/skill-market-probe-fixture.mjs | 6 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-account-skin-chrome.mjs | 59 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-agent-wsl-real.mjs | 20 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-agent-wsl-real.mjs | 21 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-agent-wsl-real.mjs | 75 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-agent-wsl-real.mjs | 76 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-background-residency.mjs | 102 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-background-tools.mjs | 198 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-bai-onboarding.mjs | 38 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-beta-usability.mjs | 95 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-capability-bridge.mjs | 131 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-chat-artifacts.mjs | 396 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-context-prompt-customizer.mjs | 54 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-control-approval.mjs | 229 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-conversation-import-restart.mjs | 72 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-conversation-scroll.mjs | 31 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-conversation-scroll.mjs | 137 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-conversation-scroll.mjs | 418 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-conversation-scroll.mjs | 423 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-conversation-settings-mcp-sync.mjs | 122 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-conversation-skills.mjs | 48 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-council.mjs | 109 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-describe-image-adaptation.mjs | 13 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-describe-image-adaptation.mjs | 51 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-describe-image-adaptation.mjs | 165 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-directory-picker.mjs | 61 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-discovery-surfaces.mjs | 82 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-dock-clarity.mjs | 74 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-dock-model-catalog.mjs | 69 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-dock-settings.mjs | 216 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-dock-settings.mjs | 509 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-dsh-host-catalog.mjs | 26 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-encrypted-sync.mjs | 80 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-gemini-remote-settings.mjs | 77 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-history-host-performance.mjs | 9 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-history-host-performance.mjs | 9 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/scripts/verify-history-host-performance.mjs | 9 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/verify-history-host-performance.mjs | 112 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-history-host-performance.mjs | 112 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/verify-history-host-performance.mjs | 113 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/scripts/verify-installer-lifecycle.mjs | 145 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-large-legacy-history.mjs | 15 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/verify-large-legacy-history.mjs | 42 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/verify-large-legacy-history.mjs | 210 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-legacy-trust-revocation.mjs | 26 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-local-search.mjs | 138 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-mcp-apps.mjs | 317 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-mouse-history.mjs | 20 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-native-plugin-pages.mjs | 29 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-native-settings-interactions.mjs | 47 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-agent-work.mjs | 297 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-agent-work.mjs | 503 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-browser-component.mjs | 117 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-browser-component.mjs | 152 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-browser-component.mjs | 166 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-browser-component.mjs | 284 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-image-drop.mjs | 380 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-local-lan-gateway.mjs | 81 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-model-preferences.mjs | 46 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-orphaned-managed-link.mjs | 20 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-orphaned-managed-link.mjs | 21 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-orphaned-managed-link.mjs | 35 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-orphaned-managed-link.mjs | 57 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-personalization.mjs | 37 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-release-browser.mjs | 200 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-release-browser.mjs | 456 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-release-browser.mjs | 628 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-remote-lan.mjs | 41 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-packaged-ssh.mjs | 60 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-particle-theme.mjs | 45 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-plugin-options.mjs | 39 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-plugin-proxy-routing.mjs | 16 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-plugin-proxy-routing.mjs | 80 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-plugin-proxy-routing.mjs | 81 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-plugin-proxy-routing.mjs | 96 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-plugin-proxy-routing.mjs | 116 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-preset-export.mjs | 34 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-privacy-subprocess.mjs | 38 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-privacy-surface.mjs | 99 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-privacy-traffic.mjs | 134 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-private-apps.mjs | 72 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-profile-migration.mjs | 41 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-profile-migration.mjs | 68 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-profile-migration.mjs | 69 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-profile-migration.mjs | 70 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-profile-migration.mjs | 76 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-profile-migration.mjs | 101 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-profile-migration.mjs | 107 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-profile-migration.mjs | 140 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-profile-migration.mjs | 192 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-profile-migration.mjs | 198 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-profile-migration.mjs | 202 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-profile-migration.mjs | 245 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-proxy-routing.mjs | 165 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-region-screenshot.mjs | 66 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-release-installer.mjs | 297 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-release-installer.mjs | 348 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-release-plugins.mjs | 12 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-release-plugins.mjs | 161 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-release-plugins.mjs | 409 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-pipe.mjs | 6 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-pipe.mjs | 6 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-pipe.mjs | 6 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-pipe.mjs | 58 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-pipe.mjs | 58 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-pipe.mjs | 66 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-provider.mjs | 7 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-provider.mjs | 7 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-provider.mjs | 7 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-provider.mjs | 19 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-provider.mjs | 20 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-provider.mjs | 45 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-provider.mjs | 160 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-provider.mjs | 160 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-settings-reload.mjs | 212 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-settings-reload.mjs | 215 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-settings-reload.mjs | 221 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/scripts/verify-runtime-settings-reload.mjs | 321 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-scanned-pdf.mjs | 247 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-selected-balance.mjs | 45 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-settings-window.mjs | 71 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-sidebar-footer.mjs | 216 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-sidebar-installed-profile.mjs | 7 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-sidebar-installed-profile.mjs | 13 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/verify-sidebar-installed-profile.mjs | 14 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-sidebar-installed-profile.mjs | 16 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-sidebar-installed-profile.mjs | 20 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-sidebar-package-pipeline.mjs | 42 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-sidebar-package-pipeline.mjs | 43 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-sidebar-package-pipeline.mjs | 44 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-sidebar-package-pipeline.mjs | 45 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-sidebar-package-pipeline.mjs | 48 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-sidebar-package-pipeline.mjs | 48 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-skill-discovery.mjs | 52 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-skill-market.mjs | 43 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-skin-caption.mjs | 32 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-skin-center.mjs | 55 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-star-prompt.mjs | 30 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-terminal.mjs | 105 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-update-shutdown.mjs | 80 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-update-shutdown.mjs | 143 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-utility-kit.mjs | 177 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-window-chrome.mjs | 106 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-workshop-lifecycle.mjs | 81 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-workshop-lifecycle.mjs | 144 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-workspace-checkpoints.mjs | 133 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-workspace-origins.mjs | 8 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/verify-workspace-origins.mjs | 12 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/scripts/verify-workspace-relocation.mjs | 38 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-workspace-relocation.mjs | 57 | DSH_HOME |
| profile-home | apps/dsh-desktop/scripts/verify-workspace-relocation.mjs | 124 | profileDir |
| profile-home | apps/dsh-desktop/scripts/verify-workspace-relocation.mjs | 129 | profileDir |
| profile-home | apps/dsh-desktop/scripts/workspace-state-probe-fixture.mjs | 3 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/scripts/workspace-state-probe-fixture.mjs | 6 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/src/automatic-repair-runner.mjs | 89 | profileDir |
| profile-home | apps/dsh-desktop/src/automatic-repair-runner.mjs | 108 | profileDir |
| profile-home | apps/dsh-desktop/src/automatic-repair-runner.mjs | 108 | profileDir |
| profile-home | apps/dsh-desktop/src/automatic-repair-runner.mjs | 120 | profileDir |
| profile-home | apps/dsh-desktop/src/automatic-repair-runner.mjs | 120 | profileDir |
| profile-home | apps/dsh-desktop/src/automatic-repair-runner.mjs | 194 | profileDir |
| profile-home | apps/dsh-desktop/src/automatic-repair-runner.mjs | 194 | profileDir |
| profile-home | apps/dsh-desktop/src/conversation-import/ledger.mjs | 81 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/desktop-data-location.mjs | 97 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/desktop-data-location.mjs | 97 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/desktop-data-location.mjs | 100 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/desktop-data-migration.mjs | 256 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/desktop-data-migration.mjs | 276 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/desktop-data-migration.mjs | 312 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 125 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 128 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 130 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 236 | runtimeHome |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 237 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 764 | runtimeHome |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 798 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 1426 | profileDir |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 1455 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 1479 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 1525 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 1582 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 1673 | profileDir |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 1710 | profileDir |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 1711 | profileDir |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 1717 | profileDir |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 1765 | profileDir |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 1773 | profileDir |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 1983 | profileDir |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 1991 | profileDir |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 1994 | profileDir |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 1995 | profileDir |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 2774 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 2828 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 2860 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 2924 | profileDir |
| profile-home | apps/dsh-desktop/src/electron-app.mjs | 2930 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 89 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 90 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 91 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 92 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 94 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 110 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 111 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 112 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 125 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 126 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 127 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 1060 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 1061 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 1062 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 1066 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 1067 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 1069 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 1072 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 1141 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 1155 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 1156 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 1161 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 1166 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 1173 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 1180 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 1185 | profileDir |
| profile-home | apps/dsh-desktop/src/extension-ipc.mjs | 1196 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-compatibility.mjs | 129 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-compatibility.mjs | 131 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-compatibility.mjs | 131 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-compatibility.mjs | 132 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 301 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 302 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 302 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 302 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 303 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 303 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 304 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 305 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 308 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 496 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 502 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 538 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 538 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 570 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 586 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 600 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 606 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 608 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 642 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 662 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 699 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 733 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 807 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugin-staging.mjs | 807 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 290 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 291 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 303 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 306 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 319 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 320 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 430 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 431 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 509 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 524 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 572 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 586 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 586 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 622 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 622 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 625 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 635 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 637 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 640 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 643 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 651 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 726 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 796 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 803 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 805 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 822 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 848 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 852 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 864 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 906 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 907 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 910 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 925 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 929 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 964 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1058 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1104 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1105 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1115 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1128 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1131 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1143 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1144 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1194 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1194 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1198 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1199 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1202 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1208 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1213 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1287 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1287 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1291 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1292 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1295 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1297 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1301 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1356 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1416 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1416 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1436 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1442 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1475 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1481 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1487 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1491 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1498 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1504 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1505 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1508 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1512 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1514 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1520 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1531 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1553 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1597 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1597 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1636 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1637 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1690 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1693 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1696 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1745 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1753 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/plugins.mjs | 1791 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/qqbot-profile-patch.mjs | 116 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/qqbot-profile-patch.mjs | 118 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/qqbot-profile-patch.mjs | 118 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/qqbot-profile-patch.mjs | 118 | profileDir |
| profile-home | apps/dsh-desktop/src/extensions/qqbot-profile-patch.mjs | 119 | profileDir |
| profile-home | apps/dsh-desktop/src/legacy-credential-compat.mjs | 10 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/legacy-credential-compat.mjs | 11 | DSH_PROFILE |
| profile-home | apps/dsh-desktop/src/plugin-recovery.mjs | 237 | profileDir |
| profile-home | apps/dsh-desktop/src/plugin-recovery.mjs | 245 | profileDir |
| profile-home | apps/dsh-desktop/src/plugin-recovery.mjs | 245 | profileDir |
| profile-home | apps/dsh-desktop/src/plugin-recovery.mjs | 246 | profileDir |
| profile-home | apps/dsh-desktop/src/plugin-recovery.mjs | 246 | profileDir |
| profile-home | apps/dsh-desktop/src/plugin-recovery.mjs | 408 | profileDir |
| profile-home | apps/dsh-desktop/src/plugin-recovery.mjs | 535 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 52 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 56 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 62 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 74 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 122 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 123 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 124 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 127 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 127 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 132 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 144 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 144 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 208 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 222 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 232 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 240 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 259 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 289 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 291 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-baseline-quarantine.mjs | 318 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-files.mjs | 25 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-files.mjs | 26 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-files.mjs | 32 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-files.mjs | 34 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-files.mjs | 35 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-files.mjs | 40 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-files.mjs | 41 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-files.mjs | 42 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-migration.mjs | 63 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-migration.mjs | 75 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-migration.mjs | 217 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-migration.mjs | 218 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-patch-commit.mjs | 105 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-patch-commit.mjs | 108 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-patch-commit.mjs | 109 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-patch-commit.mjs | 113 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-patch-commit.mjs | 115 | profileDir |
| profile-home | apps/dsh-desktop/src/profile-patch-commit.mjs | 132 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 576 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 594 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 618 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 619 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 619 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 620 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 622 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 637 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 638 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 638 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 639 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 642 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 668 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 670 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 674 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 675 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 678 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 680 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 681 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 815 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 857 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1042 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1049 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1111 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1113 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1138 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1165 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1166 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1167 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1178 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1198 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1245 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1247 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1254 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1256 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1280 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1281 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1282 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1283 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1318 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1331 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1346 | profileDir |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1398 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/src/profile.mjs | 1472 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/src/prompt-customizer-feature.mjs | 76 | profileDir |
| profile-home | apps/dsh-desktop/src/prompt-customizer-feature.mjs | 77 | profileDir |
| profile-home | apps/dsh-desktop/src/prompt-customizer-feature.mjs | 78 | profileDir |
| profile-home | apps/dsh-desktop/src/prompt-customizer-feature.mjs | 114 | profileDir |
| profile-home | apps/dsh-desktop/src/prompt-customizer-feature.mjs | 116 | profileDir |
| profile-home | apps/dsh-desktop/src/prompt-customizer-feature.mjs | 144 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-transaction.mjs | 127 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-transaction.mjs | 138 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-transaction.mjs | 138 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-transaction.mjs | 139 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-transaction.mjs | 144 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-transaction.mjs | 144 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-transaction.mjs | 163 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-transaction.mjs | 163 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-workspace.mjs | 59 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-workspace.mjs | 63 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-workspace.mjs | 74 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-workspace.mjs | 75 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-workspace.mjs | 75 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-workspace.mjs | 81 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-workspace.mjs | 279 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-workspace.mjs | 287 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-workspace.mjs | 287 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-workspace.mjs | 295 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-workspace.mjs | 295 | profileDir |
| profile-home | apps/dsh-desktop/src/repair-workspace.mjs | 396 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-browser-component.mjs | 27 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/runtime-candidate-policy.mjs | 19 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/runtime-candidate-policy.mjs | 21 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/runtime-community-index.mjs | 130 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-community-index.mjs | 131 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-controller.mjs | 715 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/runtime-controller.mjs | 716 | DSH_PROFILE |
| profile-home | apps/dsh-desktop/src/runtime-graph-validator.mjs | 71 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-graph-validator.mjs | 122 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-graph-validator.mjs | 137 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-graph-validator.mjs | 144 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-graph-validator.mjs | 183 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-graph-validator.mjs | 192 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-graph-validator.mjs | 192 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-graph-validator.mjs | 192 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-graph-validator.mjs | 198 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-graph-validator.mjs | 217 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-graph-validator.mjs | 242 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-graph-validator.mjs | 246 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-graph-validator.mjs | 271 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-integrity-audit.mjs | 56 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-integrity-audit.mjs | 63 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-launcher.mjs | 225 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/runtime-launcher.mjs | 226 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/runtime-launcher.mjs | 246 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-launcher.mjs | 253 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-provider.mjs | 224 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-provider.mjs | 228 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-provider.mjs | 229 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-provider.mjs | 230 | profileDir |
| profile-home | apps/dsh-desktop/src/runtime-provider.mjs | 231 | profileDir |
| profile-home | apps/dsh-desktop/src/skill-market-activation.mjs | 76 | profileDir |
| profile-home | apps/dsh-desktop/src/skill-market-activation.mjs | 81 | profileDir |
| profile-home | apps/dsh-desktop/src/skill-market-activation.mjs | 83 | DSH_HOME |
| profile-home | apps/dsh-desktop/src/skill-market-activation.mjs | 122 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 65 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 365 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 366 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 405 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 408 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 413 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 414 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 432 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 434 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 684 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 685 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 685 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 686 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 686 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 687 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 688 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 689 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 690 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 692 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 693 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 723 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 724 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 726 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 892 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 1013 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 1046 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 1137 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 1159 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 1177 | profileDir |
| profile-home | apps/dsh-desktop/src/user-plugin-archive.mjs | 1244 | profileDir |
| profile-home | apps/dsh-desktop/test/agent-team-runtime.test.mjs | 9 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/agent-team-runtime.test.mjs | 11 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/agent-team-runtime.test.mjs | 22 | profileDir |
| profile-home | apps/dsh-desktop/test/agent-team-runtime.test.mjs | 25 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/agent-team-runtime.test.mjs | 26 | profileDir |
| profile-home | apps/dsh-desktop/test/agent-team-runtime.test.mjs | 27 | profileDir |
| profile-home | apps/dsh-desktop/test/agent-team-runtime.test.mjs | 28 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/agent-team-runtime.test.mjs | 29 | profileDir |
| profile-home | apps/dsh-desktop/test/agent-team-runtime.test.mjs | 32 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/automatic-repair-runner.test.mjs | 47 | profileDir |
| profile-home | apps/dsh-desktop/test/automatic-repair-runner.test.mjs | 182 | profileDir |
| profile-home | apps/dsh-desktop/test/automatic-repair-runner.test.mjs | 210 | profileDir |
| profile-home | apps/dsh-desktop/test/background-scheduler-runtime.test.mjs | 9 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/background-scheduler-runtime.test.mjs | 9 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/background-scheduler-runtime.test.mjs | 19 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/background-scheduler-runtime.test.mjs | 21 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/background-scheduler-runtime.test.mjs | 70 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/background-scheduler-runtime.test.mjs | 72 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/browser-component-preflight-carrier.test.mjs | 26 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/browser-component-preflight-carrier.test.mjs | 74 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/browser-preflight-installer.test.mjs | 25 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/browser-upgrade-preflight.test.mjs | 35 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/community-home-migration.test.mjs | 176 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 15 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 15 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 15 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 20 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 43 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 109 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 142 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 143 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 177 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/desktop-data-location.test.mjs | 25 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/desktop-data-location.test.mjs | 152 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/desktop-data-location.test.mjs | 165 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/desktop-data-location.test.mjs | 179 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/desktop-data-migration.test.mjs | 297 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/desktop-v42-migration.test.mjs | 7 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/desktop-v42-migration.test.mjs | 105 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/desktop-v42-migration.test.mjs | 106 | profileDir |
| profile-home | apps/dsh-desktop/test/desktop-v53-migration.test.mjs | 12 | profileDir |
| profile-home | apps/dsh-desktop/test/desktop-v53-migration.test.mjs | 13 | profileDir |
| profile-home | apps/dsh-desktop/test/desktop-v53-migration.test.mjs | 14 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 86 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 87 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 88 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 100 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 659 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 660 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 661 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 674 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 675 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 676 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 682 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 683 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 699 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 708 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 709 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 718 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 719 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 720 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 729 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 1675 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 1676 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 1684 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 1685 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 1715 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 1716 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 1717 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 1722 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 1723 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2414 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2415 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2416 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2417 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2440 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2441 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2442 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2462 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2463 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2464 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2491 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2503 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2506 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2543 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2544 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2545 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2557 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2558 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2569 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2584 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2585 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2586 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2602 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2603 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2618 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2619 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2633 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2634 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2661 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2679 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2690 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2700 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2733 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2734 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2740 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2749 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2752 | profileDir |
| profile-home | apps/dsh-desktop/test/extension-ipc.test.mjs | 2753 | profileDir |
| profile-home | apps/dsh-desktop/test/fixtures/context-suite-host.mjs | 28 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/fixtures/context-suite-host.mjs | 34 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/fixtures/context-suite-host.mjs | 41 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/fixtures/context-suite-host.mjs | 42 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/fixtures/context-suite-host.mjs | 73 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/fixtures/direct-start/probe-package/index.mjs | 7 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/fixtures/direct-start/probe-package/index.mjs | 8 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/fixtures/direct-start/probe-package/index.mjs | 15 | DSH_PROFILE |
| profile-home | apps/dsh-desktop/test/fixtures/plugin-journal-interruption.mjs | 8 | profileDir |
| profile-home | apps/dsh-desktop/test/fixtures/plugin-journal-interruption.mjs | 9 | profileDir |
| profile-home | apps/dsh-desktop/test/fixtures/plugin-journal-interruption.mjs | 11 | profileDir |
| profile-home | apps/dsh-desktop/test/fixtures/plugin-journal-interruption.mjs | 31 | profileDir |
| profile-home | apps/dsh-desktop/test/installer-external-runtime-native.test.mjs | 39 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/installer-finish-paths.test.mjs | 21 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/installer-finish-paths.test.mjs | 48 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/installer-finish-paths.test.mjs | 65 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/installer-hardening-native.test.mjs | 125 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/installer-target-payload.test.mjs | 25 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/installer-target-payload.test.mjs | 56 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/installer-target-payload.test.mjs | 57 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/installer-target-payload.test.mjs | 70 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/installer-target-payload.test.mjs | 199 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/installer-target-payload.test.mjs | 211 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/installer-target-payload.test.mjs | 212 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/installer-target-payload.test.mjs | 231 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/installer-target-payload.test.mjs | 236 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/isolated-linker-fixtures.test.mjs | 23 | profileDir |
| profile-home | apps/dsh-desktop/test/isolated-linker-fixtures.test.mjs | 25 | profileDir |
| profile-home | apps/dsh-desktop/test/isolated-linker-fixtures.test.mjs | 29 | profileDir |
| profile-home | apps/dsh-desktop/test/isolated-linker-fixtures.test.mjs | 37 | profileDir |
| profile-home | apps/dsh-desktop/test/isolated-linker-fixtures.test.mjs | 40 | profileDir |
| profile-home | apps/dsh-desktop/test/isolated-linker-fixtures.test.mjs | 52 | profileDir |
| profile-home | apps/dsh-desktop/test/isolated-linker-fixtures.test.mjs | 62 | profileDir |
| profile-home | apps/dsh-desktop/test/legacy-credential-compat.test.mjs | 120 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/market-team-runtime.test.mjs | 7 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/market-team-runtime.test.mjs | 7 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/market-team-runtime.test.mjs | 15 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/market-team-runtime.test.mjs | 17 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/migration-runtime-environment.test.mjs | 54 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/packaged-direct-start-matrix.test.mjs | 39 | profileDir |
| profile-home | apps/dsh-desktop/test/packaged-direct-start-matrix.test.mjs | 98 | profileDir |
| profile-home | apps/dsh-desktop/test/packaged-direct-start-matrix.test.mjs | 129 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-compatibility.test.mjs | 41 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-compatibility.test.mjs | 43 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-compatibility.test.mjs | 53 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 23 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 24 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 25 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 32 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 35 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 38 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 47 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 60 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 61 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 64 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 68 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 86 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 87 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 88 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 91 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 93 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 94 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 94 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 96 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 96 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 101 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 106 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 118 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 119 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 121 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 125 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 128 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 130 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 130 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 131 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 132 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 149 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 151 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 159 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 163 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 167 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 176 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 177 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 189 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 193 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 218 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 219 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 223 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 228 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 244 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 246 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 250 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 255 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 269 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 271 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 272 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 293 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 295 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 299 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 303 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 306 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 307 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 312 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 316 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 322 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 338 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 339 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 351 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 355 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 357 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 359 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 372 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 374 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 375 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 379 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 380 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 402 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 405 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 406 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 435 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 436 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 469 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 470 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 482 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 488 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-manager-staging.test.mjs | 522 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 22 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 93 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 94 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 95 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 96 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 117 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 129 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 130 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 131 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 132 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 141 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 141 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 146 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 190 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 196 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 197 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 200 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 202 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 204 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 226 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 240 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 241 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 242 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 306 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 307 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 308 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 310 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 314 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 325 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 344 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 345 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 346 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 347 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 396 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 397 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 398 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 400 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 413 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 414 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 426 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 427 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 428 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 430 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 435 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 438 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 475 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 585 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 592 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 593 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 595 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 596 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 597 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 603 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 606 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 608 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 619 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 621 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 622 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 631 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 633 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 634 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 640 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 649 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 654 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 669 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 671 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 674 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 687 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 690 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 691 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 701 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 708 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 724 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 727 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 728 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 734 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 736 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 757 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 792 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 796 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 797 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 803 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 804 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 830 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 851 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 859 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 870 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 873 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 874 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 880 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 881 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 888 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 928 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 955 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 959 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 960 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 966 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 967 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1007 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1036 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1040 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1042 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1049 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1051 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1066 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1081 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1082 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1083 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1084 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1100 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1114 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1117 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1118 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1120 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1131 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1133 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1158 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1202 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1203 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1204 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1206 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1239 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1242 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1243 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1265 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1272 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1298 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1316 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1320 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1321 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1327 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1346 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1370 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1379 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1404 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1455 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1495 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1499 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1502 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1529 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1531 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1551 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1567 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1612 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1616 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1618 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1625 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1646 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1654 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1678 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1699 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1719 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1749 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1768 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1770 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1772 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1774 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1808 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1811 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1817 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1818 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1819 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1830 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1847 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1864 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1865 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1866 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1869 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1896 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1897 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1898 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1899 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1912 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1913 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1916 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1916 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1921 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1922 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1923 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1924 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1950 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1969 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1971 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1972 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1974 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 1992 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 2000 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 2002 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 2003 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 2004 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 2006 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 2024 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 2069 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 2100 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 2103 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 2105 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 2116 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 2121 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-recovery.test.mjs | 2165 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 14 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 19 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 22 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 23 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 28 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 29 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 33 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 34 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 35 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 61 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 62 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 76 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 78 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 78 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 87 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 104 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 111 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 121 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 140 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 180 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 187 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 196 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 200 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 208 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 209 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 210 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 218 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 218 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 231 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 239 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 239 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 244 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 251 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 256 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 263 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 263 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 276 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 281 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 281 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 293 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 318 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 318 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 321 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 322 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 326 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 341 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 345 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 345 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 372 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 393 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 393 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 405 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 431 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 431 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 441 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 442 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 446 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 447 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 448 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 477 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 491 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 495 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 497 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 498 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 499 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 508 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 509 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 513 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 514 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 515 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 517 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 532 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 545 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 545 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 556 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 566 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 569 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 569 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 578 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 578 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 584 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 585 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 598 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 598 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 608 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 608 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 620 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 640 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 643 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 646 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 646 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 652 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 653 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 669 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 669 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 675 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 738 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 739 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 752 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 754 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 759 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 759 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 760 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 760 | profileDir |
| profile-home | apps/dsh-desktop/test/plugin-staging.test.mjs | 762 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 35 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 36 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 37 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 42 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 111 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 127 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 141 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 145 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 204 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 213 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 214 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 225 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 226 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 229 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 232 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 237 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 240 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 249 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 253 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 267 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 320 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 322 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 328 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 332 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 336 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 341 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 342 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 347 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 348 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 351 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 383 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 404 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 405 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 407 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 408 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 412 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 413 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 416 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 429 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 430 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 432 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 433 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 436 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 441 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 446 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 466 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 467 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 468 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 469 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 473 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 482 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 483 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 484 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 485 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 497 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 514 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 517 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 535 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 553 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 563 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 568 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 577 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 584 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 627 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 632 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 634 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 635 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 636 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 668 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 693 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 698 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 700 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 701 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 722 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 736 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 741 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 747 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 754 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 828 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 833 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 836 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 845 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 878 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 931 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 932 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 933 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 951 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 970 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 981 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1013 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1018 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1019 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1020 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1041 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1055 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1066 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1071 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1073 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1074 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1094 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1104 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1109 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1111 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1112 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1131 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1145 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1150 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1154 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1175 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1179 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1183 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1190 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1196 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1197 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1199 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1200 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1209 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1210 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1222 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1223 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1224 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1229 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1256 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1257 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1258 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1261 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1263 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1272 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1275 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1284 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1285 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1298 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1305 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1312 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1317 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1319 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1328 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1342 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1372 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1377 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1381 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1388 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1399 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1408 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1417 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1420 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1425 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1427 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1433 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1447 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1452 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1457 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1468 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1477 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1484 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1496 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1501 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1503 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1511 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1516 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1520 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1526 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1530 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1535 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1536 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1538 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1542 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1545 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1549 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1559 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1568 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1569 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1571 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1572 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1576 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1585 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1589 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1600 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1607 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1609 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1612 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1619 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1624 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1630 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1633 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1634 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1643 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1659 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1673 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1712 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1713 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1714 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1720 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1729 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1752 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1777 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1781 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1782 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1788 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1790 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1815 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1818 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1819 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1828 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1838 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1862 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1863 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1864 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1875 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1879 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1888 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1916 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1917 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1921 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1928 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1930 | profileDir |
| profile-home | apps/dsh-desktop/test/plugins.test.mjs | 1938 | profileDir |
| profile-home | apps/dsh-desktop/test/preset-service.test.mjs | 11 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/preset-service.test.mjs | 295 | profileDir |
| profile-home | apps/dsh-desktop/test/preset-service.test.mjs | 295 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/preset-service.test.mjs | 297 | profileDir |
| profile-home | apps/dsh-desktop/test/preset-service.test.mjs | 298 | profileDir |
| profile-home | apps/dsh-desktop/test/preset-service.test.mjs | 301 | profileDir |
| profile-home | apps/dsh-desktop/test/preset-service.test.mjs | 315 | profileDir |
| profile-home | apps/dsh-desktop/test/preset-service.test.mjs | 316 | profileDir |
| profile-home | apps/dsh-desktop/test/preset-service.test.mjs | 317 | profileDir |
| profile-home | apps/dsh-desktop/test/preset-service.test.mjs | 330 | profileDir |
| profile-home | apps/dsh-desktop/test/preset-service.test.mjs | 331 | profileDir |
| profile-home | apps/dsh-desktop/test/preset-service.test.mjs | 333 | profileDir |
| profile-home | apps/dsh-desktop/test/preset-service.test.mjs | 335 | profileDir |
| profile-home | apps/dsh-desktop/test/preset-service.test.mjs | 344 | profileDir |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 15 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 22 | profileDir |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 23 | profileDir |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 38 | profileDir |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 79 | profileDir |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 79 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 80 | profileDir |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 114 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 115 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 146 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 160 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 161 | profileDir |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 164 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 173 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 186 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 201 | profileDir |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 203 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 208 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 216 | profileDir |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 222 | profileDir |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 232 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 238 | profileDir |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 240 | profileDir |
| profile-home | apps/dsh-desktop/test/profile-patch-commit.test.mjs | 253 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 46 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 53 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 54 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 61 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 62 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 65 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 69 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 70 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 74 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 75 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 82 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 83 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 84 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 89 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 127 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 151 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 152 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 161 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 171 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 276 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 276 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 277 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 278 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 283 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 293 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 304 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 315 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 315 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 316 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 327 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 329 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 338 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 342 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 354 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 354 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 355 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 356 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 368 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 383 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 483 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 490 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 669 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 670 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 674 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 686 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 687 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 690 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 692 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 806 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 810 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 819 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 820 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 821 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 826 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 828 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 869 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 871 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 872 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 879 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 880 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 881 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 882 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 887 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 888 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 889 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 900 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 901 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 902 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 907 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 909 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 910 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 911 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 970 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 972 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 972 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 976 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 986 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1046 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1052 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1056 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1059 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1068 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1074 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1076 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1081 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1085 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1088 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1098 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1101 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1105 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1123 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1144 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1145 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1146 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1147 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1148 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1149 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1149 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1153 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1155 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1159 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1178 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1178 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1179 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1184 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1188 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1204 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1208 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1211 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1217 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1227 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1231 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1239 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1246 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1253 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1263 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1265 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1274 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1286 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1287 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1296 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1302 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1313 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1314 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1319 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1327 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1333 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1343 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1344 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1353 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1365 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1398 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1399 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1403 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1406 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1407 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1409 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1424 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1434 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1435 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1436 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1448 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1455 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1461 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1462 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1463 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1482 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1488 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1513 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1513 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1518 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1521 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1527 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1528 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1529 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1551 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1560 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1566 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1567 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1568 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1597 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1604 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1612 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1613 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1614 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1627 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1633 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1641 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1642 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1643 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1659 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1663 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1669 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1670 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1671 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1697 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1701 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1709 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1710 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1711 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1726 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1730 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1737 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1738 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1739 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1753 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1758 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1770 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1771 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1772 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1776 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1779 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1788 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1789 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1790 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1825 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1839 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1845 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1851 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1851 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1865 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1878 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1894 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1895 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1899 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1901 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1903 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1918 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1920 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1921 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1922 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1924 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1925 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1935 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1936 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1939 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1939 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1941 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1968 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1970 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1979 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1980 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1980 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1983 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1988 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1988 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1991 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1998 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 1998 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2008 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2008 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2015 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2015 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2018 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2030 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2032 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2033 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2035 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2039 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2041 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2044 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2057 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2059 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2070 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2073 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2077 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2080 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2082 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2083 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2084 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2085 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2097 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2105 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2178 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2253 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2271 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2284 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2291 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2328 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2329 | profileDir |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2330 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2336 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/profile.test.mjs | 2344 | profileDir |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 8 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 17 | profileDir |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 18 | profileDir |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 22 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 24 | profileDir |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 24 | profileDir |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 32 | profileDir |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 32 | profileDir |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 34 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 37 | profileDir |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 86 | profileDir |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 90 | profileDir |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 121 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 141 | profileDir |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 148 | profileDir |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 172 | profileDir |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 175 | profileDir |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 180 | profileDir |
| profile-home | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 182 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 52 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 53 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 54 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 54 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 58 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 61 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 66 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 75 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 79 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 91 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 99 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 150 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 155 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 174 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 178 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 183 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 188 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 193 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 197 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 202 | profileDir |
| profile-home | apps/dsh-desktop/test/qqbot.test.mjs | 207 | profileDir |
| profile-home | apps/dsh-desktop/test/remote-profile-composition.test.mjs | 9 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/remote-profile-composition.test.mjs | 24 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/repair-transaction.test.mjs | 13 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-transaction.test.mjs | 15 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-transaction.test.mjs | 18 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-transaction.test.mjs | 20 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-transaction.test.mjs | 32 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-transaction.test.mjs | 36 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-transaction.test.mjs | 38 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-transaction.test.mjs | 52 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-transaction.test.mjs | 61 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 12 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 13 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 15 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 18 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 19 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 37 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 60 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 61 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 63 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 66 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 87 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 89 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 100 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 117 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 118 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 120 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 124 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 126 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 143 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 146 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 147 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 151 | profileDir |
| profile-home | apps/dsh-desktop/test/repair-workspace.test.mjs | 153 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-candidate-policy.test.mjs | 35 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/runtime-candidate-policy.test.mjs | 58 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/runtime-candidate-policy.test.mjs | 59 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/runtime-candidate-policy.test.mjs | 59 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/runtime-candidate-policy.test.mjs | 60 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/runtime-candidate-policy.test.mjs | 60 | DSH_HOME |
| profile-home | apps/dsh-desktop/test/runtime-config-editor.test.mjs | 28 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-config-editor.test.mjs | 31 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-config-editor.test.mjs | 32 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-config-editor.test.mjs | 33 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-config-editor.test.mjs | 34 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-config-editor.test.mjs | 47 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-config-editor.test.mjs | 49 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-config-editor.test.mjs | 57 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-controller.test.mjs | 660 | DSH_PROFILE |
| profile-home | apps/dsh-desktop/test/runtime-frontend-assets.test.mjs | 12 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/runtime-frontend-assets.test.mjs | 12 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/runtime-frontend-assets.test.mjs | 12 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/runtime-frontend-assets.test.mjs | 59 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/runtime-frontend-assets.test.mjs | 82 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/runtime-frontend-assets.test.mjs | 83 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/runtime-graph-validator.test.mjs | 19 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-graph-validator.test.mjs | 20 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-graph-validator.test.mjs | 24 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-graph-validator.test.mjs | 28 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-graph-validator.test.mjs | 44 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-graph-validator.test.mjs | 73 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-graph-validator.test.mjs | 77 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-graph-validator.test.mjs | 147 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-graph-validator.test.mjs | 171 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-graph-validator.test.mjs | 194 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-graph-validator.test.mjs | 196 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-graph-validator.test.mjs | 214 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-graph-validator.test.mjs | 225 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-graph-validator.test.mjs | 228 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-graph-validator.test.mjs | 249 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-graph-validator.test.mjs | 252 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 31 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 32 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 120 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 129 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 137 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 142 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 149 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 549 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 550 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 551 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 554 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 556 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 563 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 568 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 574 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 620 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 622 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/runtime-integration.test.mjs | 723 | resolveDshCliPath |
| profile-home | apps/dsh-desktop/test/runtime-integrity-audit.test.mjs | 12 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-integrity-audit.test.mjs | 20 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-legacy-settings.test.mjs | 589 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-legacy-settings.test.mjs | 590 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-legacy-settings.test.mjs | 591 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-legacy-settings.test.mjs | 604 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-permission-presets.test.mjs | 138 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-permission-presets.test.mjs | 139 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-permission-presets.test.mjs | 140 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-permission-presets.test.mjs | 141 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-permission-presets.test.mjs | 151 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-permission-presets.test.mjs | 156 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-provider.test.mjs | 53 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-provider.test.mjs | 129 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-provider.test.mjs | 135 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-provider.test.mjs | 222 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-provider.test.mjs | 236 | profileDir |
| profile-home | apps/dsh-desktop/test/runtime-settings-reload.test.mjs | 102 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/sdk-contracts.test.mjs | 10 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/sdk-contracts.test.mjs | 37 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/sdk-contracts.test.mjs | 60 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/session-preservation.test.mjs | 23 | profileDir |
| profile-home | apps/dsh-desktop/test/sidebar-terminal-routing.test.mjs | 7 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/sidebar-terminal-routing.test.mjs | 22 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 28 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 29 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 30 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 35 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 36 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 38 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 40 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 41 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 42 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 68 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 72 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 92 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 92 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 93 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 93 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 97 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 100 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 103 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 105 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 106 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 140 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 141 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 149 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 150 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 157 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 161 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 162 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 167 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 171 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 172 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 175 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 179 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 187 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 193 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 201 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 202 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 203 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 227 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 235 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 239 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 255 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 260 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 262 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 270 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 274 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market-activation.test.mjs | 276 | profileDir |
| profile-home | apps/dsh-desktop/test/skill-market.test.mjs | 17 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/skill-market.test.mjs | 81 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/skill-market.test.mjs | 85 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/skill-market.test.mjs | 88 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/skill-market.test.mjs | 98 | ensureDesktopProfile |
| profile-home | apps/dsh-desktop/test/skin-desktop-adaptation.test.mjs | 9 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/skin-desktop-adaptation.test.mjs | 14 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/startup-diagnostics.test.mjs | 370 | profileDir |
| profile-home | apps/dsh-desktop/test/startup-diagnostics.test.mjs | 371 | profileDir |
| profile-home | apps/dsh-desktop/test/startup-diagnostics.test.mjs | 372 | profileDir |
| profile-home | apps/dsh-desktop/test/startup-diagnostics.test.mjs | 373 | profileDir |
| profile-home | apps/dsh-desktop/test/startup-diagnostics.test.mjs | 375 | profileDir |
| profile-home | apps/dsh-desktop/test/startup-diagnostics.test.mjs | 387 | profileDir |
| profile-home | apps/dsh-desktop/test/startup-diagnostics.test.mjs | 396 | profileDir |
| profile-home | apps/dsh-desktop/test/startup-diagnostics.test.mjs | 397 | profileDir |
| profile-home | apps/dsh-desktop/test/startup-diagnostics.test.mjs | 398 | profileDir |
| profile-home | apps/dsh-desktop/test/startup-diagnostics.test.mjs | 399 | profileDir |
| profile-home | apps/dsh-desktop/test/startup-diagnostics.test.mjs | 431 | profileDir |
| profile-home | apps/dsh-desktop/test/startup-diagnostics.test.mjs | 432 | profileDir |
| profile-home | apps/dsh-desktop/test/startup-diagnostics.test.mjs | 433 | profileDir |
| profile-home | apps/dsh-desktop/test/startup-diagnostics.test.mjs | 435 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 31 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 32 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 51 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 57 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 71 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 71 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 101 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 108 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 134 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 134 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 153 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 153 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 181 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 181 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 185 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 193 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 202 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 209 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 218 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 218 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 226 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 226 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 238 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 238 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 246 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 246 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 255 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 255 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 264 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 264 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 278 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 278 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 288 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 288 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 299 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 299 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 300 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 300 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 316 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 316 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 327 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 327 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 337 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 337 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 341 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 349 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 374 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 374 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 437 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 437 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 447 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 451 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 465 | profileDir |
| profile-home | apps/dsh-desktop/test/user-plugin-archive.test.mjs | 465 | profileDir |
| profile-home | apps/dsh-desktop/test/workspace-origins.test.mjs | 6 | resolveRuntimePackages |
| profile-home | apps/dsh-desktop/test/workspace-origins.test.mjs | 44 | resolveRuntimePackages |
| profile-home | packages/dsh-agent-inbox/src/workbench/local-host.ts | 8 | DSH_HOME |
| profile-home | packages/dsh-agent-inbox/src/workbench/local-host.ts | 8 | DSH_PROFILE |
| profile-home | packages/dsh-chat-artifacts/src/host/private-app-store.ts | 28 | DSH_HOME |
| profile-home | packages/dsh-chat-artifacts/src/host/utility-download-route.ts | 171 | DSH_PROFILE |
| profile-home | packages/dsh-chat-artifacts/src/host/utility-download-route.ts | 173 | DSH_HOME |
| profile-home | packages/dsh-data-location/src/client/Panel.tsx | 22 | DSH_HOME |
| profile-home | packages/dsh-data-location/src/client/Panel.tsx | 37 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/acp/acp-agent-manager.ts | 91 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/agent-wsl-permission.ts | 14 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/agent-wsl-permission.ts | 14 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/agent-wsl-permission.ts | 17 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/connectors/connector-registry-service.ts | 100 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/folder-watch-tool.ts | 24 | DSH_PROFILE |
| profile-home | packages/dsh-desktop-compat/src/folder-watch-tool.ts | 26 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/mcp-sync/transaction.ts | 127 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/ningbaiuse-play-store.ts | 154 | DSH_PROFILE |
| profile-home | packages/dsh-desktop-compat/src/ningbaiuse-play-store.ts | 156 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/personal-routines.ts | 48 | DSH_PROFILE |
| profile-home | packages/dsh-desktop-compat/src/personal-routines.ts | 50 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/skin-state.ts | 52 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/src/skin-state.ts | 52 | DSH_PROFILE |
| profile-home | packages/dsh-desktop-compat/src/skin-state.ts | 57 | profileDir |
| profile-home | packages/dsh-desktop-compat/src/skin-state.ts | 58 | profileDir |
| profile-home | packages/dsh-desktop-compat/src/skin-state.ts | 62 | profileDir |
| profile-home | packages/dsh-desktop-compat/src/skin-state.ts | 82 | profileDir |
| profile-home | packages/dsh-desktop-compat/src/web-change-watch-tool.ts | 51 | DSH_PROFILE |
| profile-home | packages/dsh-desktop-compat/src/web-change-watch-tool.ts | 56 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/tests/connector-registry.spec.ts | 566 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/tests/folder-watch-rules.spec.ts | 303 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/tests/folder-watch-rules.spec.ts | 304 | DSH_PROFILE |
| profile-home | packages/dsh-desktop-compat/tests/skin-state.spec.ts | 22 | profileDir |
| profile-home | packages/dsh-desktop-compat/tests/skin-state.spec.ts | 23 | profileDir |
| profile-home | packages/dsh-desktop-compat/tests/skin-state.spec.ts | 24 | profileDir |
| profile-home | packages/dsh-desktop-compat/tests/skin-state.spec.ts | 29 | profileDir |
| profile-home | packages/dsh-desktop-compat/tests/skin-state.spec.ts | 35 | profileDir |
| profile-home | packages/dsh-desktop-compat/tests/web-change-watch-tool.spec.ts | 21 | DSH_HOME |
| profile-home | packages/dsh-desktop-compat/tests/web-change-watch-tool.spec.ts | 22 | DSH_PROFILE |
| profile-home | packages/dsh-doc-ingest/src/host/document.ts | 42 | DSH_HOME |
| profile-home | packages/dsh-doc-ingest/src/host/media-tools.ts | 179 | DSH_HOME |
| profile-home | packages/dsh-doc-ingest/src/host/parse-cache.ts | 31 | DSH_HOME |
| profile-home | packages/dsh-doc-ingest/src/index.ts | 171 | DSH_HOME |
| profile-home | packages/dsh-doc-ingest/tests/ods-visibility.spec.ts | 30 | DSH_HOME |
| profile-home | packages/dsh-doc-ingest/tests/parse-cache.spec.ts | 28 | DSH_HOME |
| profile-home | packages/dsh-doc-ingest/tests/parse-cache.spec.ts | 50 | DSH_HOME |
| profile-home | packages/dsh-doc-ingest/tests/registration.spec.ts | 103 | DSH_HOME |
| profile-home | packages/dsh-git-graph/src/host/worktree-service.ts | 214 | DSH_HOME |
| profile-home | packages/dsh-git-graph/src/index.ts | 82 | DSH_HOME |
| profile-home | packages/dsh-im-hub/src/host/private-settings-file.ts | 10 | DSH_HOME |
| profile-home | packages/dsh-im-hub/src/host/private-settings-file.ts | 12 | DSH_HOME |
| profile-home | packages/dsh-liangshen/src/dsh-home.ts | 3 | DSH_HOME |
| profile-home | packages/dsh-liangshen/src/dsh-home.ts | 20 | DSH_HOME |
| profile-home | packages/dsh-liangshen/src/dsh-home.ts | 25 | DSH_HOME |
| profile-home | packages/dsh-liangshen/src/index.test.ts | 7 | DSH_HOME |
| profile-home | packages/dsh-liangshen/src/index.test.ts | 27 | DSH_HOME |
| profile-home | packages/dsh-liangshen/src/index.test.ts | 33 | DSH_HOME |
| profile-home | packages/dsh-liangshen/src/index.test.ts | 36 | DSH_HOME |
| profile-home | packages/dsh-liangshen/src/index.test.ts | 42 | DSH_HOME |
| profile-home | packages/dsh-liangshen/src/index.test.ts | 48 | DSH_HOME |
| profile-home | packages/dsh-liangshen/src/index.test.ts | 51 | DSH_HOME |
| profile-home | packages/dsh-liangshen/src/index.test.ts | 57 | DSH_HOME |
| profile-home | packages/dsh-liangshen/src/index.test.ts | 63 | DSH_HOME |
| profile-home | packages/dsh-liangshen/src/index.ts | 54 | DSH_HOME |
| profile-home | packages/dsh-liangshen/src/index.ts | 57 | DSH_HOME |
| profile-home | packages/dsh-live-stats/src/ledger-store.ts | 91 | DSH_HOME |
| profile-home | packages/dsh-live-stats/src/ledger-store.ts | 93 | DSH_HOME |
| profile-home | packages/dsh-pet/src/dsh-home.test.ts | 7 | DSH_HOME |
| profile-home | packages/dsh-pet/src/dsh-home.test.ts | 12 | DSH_HOME |
| profile-home | packages/dsh-pet/src/dsh-home.test.ts | 14 | DSH_HOME |
| profile-home | packages/dsh-pet/src/dsh-home.test.ts | 19 | DSH_HOME |
| profile-home | packages/dsh-pet/src/dsh-home.test.ts | 23 | DSH_HOME |
| profile-home | packages/dsh-pet/src/dsh-home.test.ts | 25 | DSH_HOME |
| profile-home | packages/dsh-pet/src/dsh-home.test.ts | 31 | DSH_HOME |
| profile-home | packages/dsh-pet/src/dsh-home.ts | 3 | DSH_HOME |
| profile-home | packages/dsh-pet/src/dsh-home.ts | 20 | DSH_HOME |
| profile-home | packages/dsh-pet/src/dsh-home.ts | 25 | DSH_HOME |
| profile-home | packages/dsh-pet/src/persist.ts | 3 | DSH_HOME |
| profile-home | packages/dsh-pet/src/persist.ts | 64 | DSH_HOME |
| profile-home | packages/dsh-pet/src/persist.ts | 65 | DSH_HOME |
| profile-home | packages/dsh-pet/src/service.ts | 52 | DSH_HOME |
| profile-home | packages/dsh-privacy-shield/src/sensitive-reads.ts | 27 | DSH_HOME |
| profile-home | packages/dsh-remote-web-ui/src/hosts/registry.ts | 49 | DSH_HOME |
| profile-home | packages/dsh-remote-web-ui/src/index.ts | 380 | profileDir |
| profile-home | packages/dsh-remote-web-ui/src/index.ts | 380 | profileDir |
| profile-home | packages/dsh-remote-web-ui/src/tunnel.ts | 89 | DSH_HOME |
| profile-home | packages/dsh-remote-web-ui/src/update.ts | 211 | profileDir |
| profile-home | packages/dsh-remote-web-ui/src/update.ts | 232 | profileDir |
| profile-home | packages/dsh-remote-web-ui/src/update.ts | 386 | profileDir |
| profile-home | packages/dsh-remote-web-ui/src/update.ts | 427 | profileDir |
| profile-home | packages/dsh-remote-web-ui/src/workbench/local-host.ts | 8 | DSH_HOME |
| profile-home | packages/dsh-remote-web-ui/src/workbench/local-host.ts | 8 | DSH_PROFILE |
| profile-home | packages/dsh-remote-web-ui/tests/tunnel.spec.ts | 82 | DSH_HOME |
| profile-home | packages/dsh-remote-web-ui/tests/tunnel.spec.ts | 83 | DSH_HOME |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 49 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 50 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 55 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 61 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 181 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 182 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 184 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 200 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 201 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 203 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 213 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 248 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 249 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 253 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 291 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 297 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 298 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 302 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 356 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 367 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 380 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 401 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 413 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 427 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 443 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 458 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 478 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 490 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 499 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 514 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 528 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 546 | profileDir |
| profile-home | packages/dsh-remote-web-ui/tests/update.spec.ts | 564 | profileDir |
| profile-home | packages/dsh-ssh/src/store.ts | 24 | DSH_HOME |
| profile-home | packages/dsh-ssh/src/store.ts | 26 | DSH_HOME |
| profile-home | packages/dsh-ssh/tests/store.test.ts | 123 | DSH_HOME |
| profile-home | packages/dsh-ssh/tests/store.test.ts | 125 | DSH_HOME |
| profile-home | packages/dsh-task-board/scripts/dsh-task-board.js | 30 | DSH_HOME |
| profile-home | packages/dsh-task-board/src/index.ts | 83 | DSH_PROFILE |
| profile-home | packages/dsh-task-board/src/index.ts | 90 | DSH_PROFILE |
| profile-home | packages/dsh-task-board/src/index.ts | 107 | DSH_PROFILE |
| profile-home | packages/dsh-task-board/src/index.ts | 108 | DSH_HOME |
| profile-home | packages/dsh-task-board/tests/cli.spec.ts | 35 | DSH_HOME |
| profile-home | packages/dsh-task-board/tests/cli.spec.ts | 36 | DSH_HOME |
| profile-home | packages/dsh-value-mode/src/dsh-home.ts | 3 | DSH_HOME |
| profile-home | packages/dsh-value-mode/src/dsh-home.ts | 20 | DSH_HOME |
| profile-home | packages/dsh-value-mode/src/dsh-home.ts | 25 | DSH_HOME |
| profile-home | packages/dsh-web-ui-settings/src/client/generated/community.ts | 101 | DSH_HOME |
| profile-home | packages/dsh-web-ui-settings/src/client/generated/community.ts | 101 | DSH_HOME |
| profile-home | packages/dsh-web-ui-settings/src/client/generated/community.ts | 147 | DSH_HOME |
| profile-home | packages/dsh-web-ui-settings/src/client/generated/community.ts | 147 | DSH_HOME |
| profile-home | packages/dsh-win-control/src/host/private-settings-file.ts | 10 | DSH_HOME |
| profile-home | packages/dsh-win-control/src/host/private-settings-file.ts | 12 | DSH_HOME |
| profile-home | packages/dsh-win-control/src/host/toolchain.ts | 346 | profileDir |
| profile-home | packages/dsh-win-control/src/host/toolchain.ts | 351 | profileDir |
| profile-home | packages/dsh-win-control/src/host/toolchain.ts | 354 | profileDir |
| profile-home | packages/dsh-win-control/src/host/toolchain.ts | 361 | profileDir |
| profile-home | packages/dsh-win-control/src/host/toolchain.ts | 507 | profileDir |
| profile-home | packages/dsh-win-control/src/host/toolchain.ts | 583 | profileDir |
| profile-home | packages/dsh-win-control/src/host/toolchain.ts | 583 | profileDir |
| profile-home | packages/dsh-win-control/src/host/toolchain.ts | 583 | profileDir |
| profile-home | packages/dsh-win-control/src/host/toolchain.ts | 584 | profileDir |
| profile-home | packages/dsh-win-control/src/host/toolchain.ts | 586 | profileDir |
| profile-home | packages/dsh-win-control/src/index.ts | 178 | profileDir |
| profile-home | packages/dsh-win-control/src/index.ts | 179 | profileDir |
| profile-home | packages/dsh-win-control/src/index.ts | 180 | profileDir |
| profile-home | packages/dsh-win-control/tests/bridge-profile.spec.ts | 27 | DSH_HOME |
| profile-home | packages/dsh-win-control/tests/settings.spec.ts | 18 | DSH_HOME |
| profile-home | packages/dsh-win-control/tests/settings.spec.ts | 19 | DSH_HOME |
| profile-home | packages/dsh-win-control/tests/toolchain.spec.ts | 68 | profileDir |
| profile-home | packages/dsh-win-control/tests/toolchain.spec.ts | 95 | profileDir |
| profile-home | packages/dsh-win-control/tests/toolchain.spec.ts | 109 | profileDir |
| profile-home | packages/dsh-win-control/tests/toolchain.spec.ts | 126 | profileDir |
| profile-home | packages/dsh-win-control/tests/toolchain.spec.ts | 139 | profileDir |
| profile-home | packages/nbfast/src/host/private-settings-file.ts | 10 | DSH_HOME |
| profile-home | packages/nbfast/src/host/private-settings-file.ts | 12 | DSH_HOME |
| profile-home | packages/nbfast/tests/settings.spec.ts | 18 | DSH_HOME |
| profile-home | packages/nbfast/tests/settings.spec.ts | 19 | DSH_HOME |
| profile-home | packages/nbfast/tests/tool-registry.spec.ts | 91 | DSH_HOME |
| profile-home | packages/skins/skin-center/src/skin-switch.ts | 580 | DSH_HOME |
| profile-home | packages/skins/skin-center/src/skin-switch.ts | 589 | DSH_HOME |
| profile-home | packages/skins/skin-center/src/skin-switch.ts | 597 | DSH_PROFILE |
| profile-home | packages/skins/skin-center/src/skin-switch.ts | 616 | DSH_PROFILE |
| profile-home | packages/skins/skin-center/src/skin-switch.ts | 639 | DSH_HOME |
| profile-home | packages/skins/skin-center/src/skin-switch.ts | 645 | profileDir |
| profile-home | packages/skins/skin-center/src/skin-switch.ts | 647 | profileDir |
| profile-home | packages/skins/skin-center/src/skin-switch.ts | 649 | profileDir |
| profile-home | packages/skins/skin-center/src/skin-switch.ts | 650 | profileDir |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 290 | DSH_HOME |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 291 | DSH_HOME |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 294 | DSH_HOME |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 306 | DSH_HOME |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 308 | DSH_HOME |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 312 | DSH_HOME |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 317 | DSH_HOME |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 321 | DSH_HOME |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 334 | DSH_HOME |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 347 | DSH_PROFILE |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 352 | DSH_PROFILE |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 356 | DSH_PROFILE |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 376 | DSH_PROFILE |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 386 | DSH_PROFILE |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 386 | DSH_HOME |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 391 | DSH_PROFILE |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 409 | profileDir |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 410 | profileDir |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 412 | profileDir |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 414 | DSH_PROFILE |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 414 | DSH_HOME |
| profile-home | packages/skins/skin-center/tests/skin-switch.spec.ts | 416 | profileDir |
| profile-home | scripts/audit-dsh-coupling.mjs | 33 | ensureDesktopProfile |
| profile-home | scripts/audit-dsh-coupling.mjs | 33 | resolveRuntimePackages |
| profile-home | scripts/audit-dsh-coupling.mjs | 33 | resolveDshCliPath |
| profile-home | scripts/audit-dsh-coupling.mjs | 33 | DSH_HOME |
| profile-home | scripts/audit-dsh-coupling.mjs | 33 | DSH_PROFILE |
| profile-home | scripts/audit-dsh-coupling.mjs | 33 | profileDir |
| profile-home | scripts/audit-dsh-coupling.mjs | 33 | runtimeHome |
| profile-home | scripts/dsh-skin.test.mjs | 21 | DSH_HOME |
| profile-home | scripts/dsh-skin.test.mjs | 68 | DSH_HOME |
| profile-home | scripts/dsh-skin.test.mjs | 75 | DSH_HOME |
| profile-home | scripts/dsh-skin.test.mjs | 87 | DSH_HOME |
| profile-home | scripts/dsh-skin.test.mjs | 102 | DSH_HOME |
| profile-home | scripts/dsh-skin.test.mjs | 120 | DSH_HOME |
| profile-home | scripts/dsh-skin.test.mjs | 126 | DSH_HOME |
| profile-home | scripts/ningbainbdsh.test.mjs | 8 | ensureDesktopProfile |
| profile-home | scripts/ningbainbdsh.test.mjs | 67 | ensureDesktopProfile |
| profile-home | scripts/verify-builtin-plugin-adaptation.mjs | 16 | resolveRuntimePackages |
| profile-home | scripts/verify-builtin-plugin-adaptation.mjs | 59 | resolveRuntimePackages |
| profile-home | scripts/verify-builtin-plugin-adaptation.mjs | 60 | resolveRuntimePackages |
| profile-home | shared/host/dsh-home.ts | 2 | DSH_HOME |
| profile-home | shared/host/dsh-home.ts | 19 | DSH_HOME |
| profile-home | shared/host/dsh-home.ts | 24 | DSH_HOME |
| profile-home | shared/host/private-settings-file.ts | 9 | DSH_HOME |
| profile-home | shared/host/private-settings-file.ts | 11 | DSH_HOME |
| profile-home | shared/tests/dsh-home.spec.ts | 19 | DSH_HOME |
| profile-home | shared/tests/dsh-home.spec.ts | 20 | DSH_HOME |
| profile-home | shared/tests/dsh-home.spec.ts | 21 | DSH_HOME |
| profile-home | shared/tests/dsh-home.spec.ts | 25 | DSH_HOME |
| profile-home | shared/workbench/local-host.ts | 7 | DSH_HOME |
| profile-home | shared/workbench/local-host.ts | 7 | DSH_PROFILE |
| runtime-lifecycle | apps/dsh-desktop/scripts/verify-history-host-performance.mjs | 117 | start |
| runtime-lifecycle | apps/dsh-desktop/scripts/verify-runtime-pipe.mjs | 77 | start |
| runtime-lifecycle | apps/dsh-desktop/scripts/verify-runtime-settings-reload.mjs | 233 | start |
| runtime-lifecycle | apps/dsh-desktop/scripts/verify-runtime-settings-reload.mjs | 292 | restart |
| runtime-lifecycle | apps/dsh-desktop/src/electron-app.mjs | 744 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/electron-app.mjs | 749 | start |
| runtime-lifecycle | apps/dsh-desktop/src/electron-app.mjs | 1402 | recover |
| runtime-lifecycle | apps/dsh-desktop/src/electron-app.mjs | 1985 | recover |
| runtime-lifecycle | apps/dsh-desktop/src/electron-app.mjs | 2437 | recover |
| runtime-lifecycle | apps/dsh-desktop/src/electron-app.mjs | 2758 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/electron-app.mjs | 2760 | start |
| runtime-lifecycle | apps/dsh-desktop/src/electron-app.mjs | 2775 | recover |
| runtime-lifecycle | apps/dsh-desktop/src/electron-app.mjs | 3256 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/electron-app.mjs | 3262 | start |
| runtime-lifecycle | apps/dsh-desktop/src/extension-ipc.mjs | 434 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/extension-ipc.mjs | 453 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/extension-ipc.mjs | 1160 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/extension-ipc.mjs | 1174 | start |
| runtime-lifecycle | apps/dsh-desktop/src/extension-ipc.mjs | 1358 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/extension-ipc.mjs | 1360 | start |
| runtime-lifecycle | apps/dsh-desktop/src/menu.mjs | 82 | restart |
| runtime-lifecycle | apps/dsh-desktop/src/plugin-recovery.mjs | 967 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/plugin-recovery.mjs | 975 | start |
| runtime-lifecycle | apps/dsh-desktop/src/plugin-recovery.mjs | 1085 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/plugin-recovery.mjs | 1096 | start |
| runtime-lifecycle | apps/dsh-desktop/src/plugin-recovery.mjs | 1105 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/plugin-recovery.mjs | 1118 | start |
| runtime-lifecycle | apps/dsh-desktop/src/plugin-recovery.mjs | 1149 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/plugin-recovery.mjs | 1157 | start |
| runtime-lifecycle | apps/dsh-desktop/src/plugin-recovery.mjs | 1162 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/plugin-recovery.mjs | 1174 | start |
| runtime-lifecycle | apps/dsh-desktop/src/plugin-recovery.mjs | 1179 | start |
| runtime-lifecycle | apps/dsh-desktop/src/repair-runtime-controller.mjs | 90 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/repair-runtime-controller.mjs | 123 | start |
| runtime-lifecycle | apps/dsh-desktop/src/runtime-mutation-coordinator.mjs | 8 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/runtime-mutation-coordinator.mjs | 8 | start |
| runtime-lifecycle | apps/dsh-desktop/src/runtime-mutation-coordinator.mjs | 141 | start |
| runtime-lifecycle | apps/dsh-desktop/src/runtime-mutation-coordinator.mjs | 210 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/runtime-mutation-coordinator.mjs | 246 | start |
| runtime-lifecycle | apps/dsh-desktop/src/runtime-provider.mjs | 191 | start |
| runtime-lifecycle | apps/dsh-desktop/src/runtime-provider.mjs | 195 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/runtime-provider.mjs | 202 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/runtime-provider.mjs | 208 | restart |
| runtime-lifecycle | apps/dsh-desktop/src/runtime-provider.mjs | 209 | stop |
| runtime-lifecycle | apps/dsh-desktop/src/runtime-provider.mjs | 210 | start |
| runtime-lifecycle | apps/dsh-desktop/test/agent-team-runtime.test.mjs | 38 | start |
| runtime-lifecycle | apps/dsh-desktop/test/background-scheduler-runtime.test.mjs | 28 | start |
| runtime-lifecycle | apps/dsh-desktop/test/background-scheduler-runtime.test.mjs | 78 | start |
| runtime-lifecycle | apps/dsh-desktop/test/custom-presets-runtime.test.mjs | 145 | start |
| runtime-lifecycle | apps/dsh-desktop/test/install-recovery.test.mjs | 27 | start |
| runtime-lifecycle | apps/dsh-desktop/test/market-team-runtime.test.mjs | 18 | start |
| runtime-lifecycle | apps/dsh-desktop/test/packaged-release-browser-readiness.test.mjs | 87 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/packaged-release-browser-readiness.test.mjs | 94 | start |
| runtime-lifecycle | apps/dsh-desktop/test/packaged-release-browser-readiness.test.mjs | 110 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/prompt-customizer-feature.test.mjs | 36 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 65 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 67 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 80 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 178 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 179 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 206 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 207 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 231 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 232 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 571 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 582 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 592 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 654 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 677 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 699 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 740 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 782 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 788 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 790 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 798 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 815 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 854 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 902 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 935 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 943 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 964 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 974 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 993 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1015 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1041 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1045 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1046 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1058 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1088 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1093 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1094 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1136 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1142 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1143 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1144 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1160 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1190 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1228 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1326 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1331 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1457 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-controller.test.mjs | 1460 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-frontend-assets.test.mjs | 86 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-integration.test.mjs | 580 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-integration.test.mjs | 628 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-integration.test.mjs | 721 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-integration.test.mjs | 730 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-shutdown-control.test.mjs | 120 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-shutdown-control.test.mjs | 132 | stop |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-startup-phase.test.mjs | 56 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-startup-phase.test.mjs | 72 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-startup-phase.test.mjs | 94 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-startup-phase.test.mjs | 115 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-startup-phase.test.mjs | 142 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-startup-phase.test.mjs | 160 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-startup-phase.test.mjs | 176 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-startup-phase.test.mjs | 191 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-startup-phase.test.mjs | 205 | start |
| runtime-lifecycle | apps/dsh-desktop/test/runtime-startup-phase.test.mjs | 220 | start |
| runtime-lifecycle | apps/dsh-desktop/test/update-diagnostics.test.mjs | 99 | start |
| runtime-lifecycle | apps/dsh-desktop/test/update-diagnostics.test.mjs | 139 | start |
| runtime-lifecycle | apps/dsh-desktop/test/updater.test.mjs | 127 | start |
| runtime-lifecycle | packages/dsh-particle-theme/src/client/index.ts | 76 | start |
| runtime-lifecycle | packages/dsh-particle-theme/tests/controller.spec.ts | 31 | start |
| runtime-lifecycle | packages/dsh-particle-theme/tests/controller.spec.ts | 57 | start |
| runtime-lifecycle | packages/dsh-particle-theme/tests/controller.spec.ts | 74 | start |
| runtime-lifecycle | packages/dsh-particle-theme/tests/controller.spec.ts | 97 | start |
| runtime-lifecycle | packages/dsh-particle-theme/tests/controller.spec.ts | 127 | start |
| runtime-lifecycle | packages/dsh-particle-theme/tests/controller.spec.ts | 162 | start |
| runtime-lifecycle | packages/dsh-task-board/src/client/index.ts | 226 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/board-persistence.spec.tsx | 21 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/controller-persistence.spec.ts | 31 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/controller-persistence.spec.ts | 237 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/controller-persistence.spec.ts | 271 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/controller-use-cases.spec.ts | 170 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/controller.spec.ts | 66 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/controller.spec.ts | 249 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/controller.spec.ts | 350 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/controller.spec.ts | 377 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/controller.spec.ts | 403 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/controller.spec.ts | 468 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/controller.spec.ts | 509 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/controller.spec.ts | 551 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/controller.spec.ts | 724 | start |
| runtime-lifecycle | packages/dsh-task-board/tests/controller.spec.ts | 851 | start |
| runtime-lifecycle | packages/dsh-web-ui-settings/tests/relay-connect.spec.ts | 10 | start |
| runtime-lifecycle | packages/dsh-web-ui-settings/tests/relay-connect.spec.ts | 44 | start |
| runtime-lifecycle | packages/dsh-web-ui-settings/tests/relay-connect.spec.ts | 44 | start |
| runtime-lifecycle | packages/dsh-web-ui-settings/tests/relay-connect.spec.ts | 53 | start |
| runtime-lifecycle | packages/dsh-web-ui-settings/tests/relay-connect.spec.ts | 57 | start |
| runtime-lifecycle | packages/dsh-web-ui-settings/tests/relay-connect.spec.ts | 77 | start |
| session | apps/dsh-desktop/scripts/release-plugins-host-fixture.mjs | 108 | create |
| session | apps/dsh-desktop/scripts/verify-describe-image-adaptation.mjs | 69 | create |
| session | apps/dsh-desktop/scripts/verify-release-installer.mjs | 78 | get |
| session | apps/dsh-desktop/src/conversation-import/session-bridge.mjs | 231 | create |
| session | apps/dsh-desktop/src/conversation-import/session-bridge.mjs | 233 | get |
| session | apps/dsh-desktop/test/conversation-import/batch-service.test.mjs | 52 | get |
| session | apps/dsh-desktop/test/conversation-import/batch-service.test.mjs | 235 | get |
| session | apps/dsh-desktop/test/conversation-import/host-persistence.test.mjs | 80 | get |
| session | apps/dsh-desktop/test/manual-compaction.test.mjs | 84 | create |
| session | apps/dsh-desktop/test/primary-control-approval.test.mjs | 28 | create |
| session | packages/dsh-agent-inbox/src/index.ts | 90 | list |
| session | packages/dsh-agent-inbox/src/index.ts | 93 | list |
| session | packages/dsh-aionui-panel/src/index.ts | 50 | get |
| session | packages/dsh-chat-artifacts/src/host/file-organizer-routes.ts | 115 | get |
| session | packages/dsh-chat-artifacts/src/host/file-organizer-routes.ts | 120 | get |
| session | packages/dsh-chat-artifacts/src/host/file-organizer-routes.ts | 139 | get |
| session | packages/dsh-chat-artifacts/src/host/file-organizer-routes.ts | 142 | get |
| session | packages/dsh-chat-artifacts/src/host/mcp-app-bridge.ts | 162 | get |
| session | packages/dsh-chat-artifacts/src/host/office-tools.ts | 50 | get |
| session | packages/dsh-chat-artifacts/src/host/utility-download-route.ts | 139 | get |
| session | packages/dsh-chat-artifacts/src/host/utility-download-route.ts | 147 | get |
| session | packages/dsh-chat-artifacts/src/index.ts | 252 | get |
| session | packages/dsh-chat-artifacts/src/index.ts | 296 | get |
| session | packages/dsh-chat-artifacts/src/index.ts | 310 | get |
| session | packages/dsh-chat-artifacts/tests/tool.spec.ts | 95 | create |
| session | packages/dsh-chat-artifacts/tests/tool.spec.ts | 96 | create |
| session | packages/dsh-chat-artifacts/tests/tool.spec.ts | 116 | create |
| session | packages/dsh-chat-artifacts/tests/tool.spec.ts | 128 | create |
| session | packages/dsh-chat-artifacts/tests/tool.spec.ts | 147 | create |
| session | packages/dsh-chat-artifacts/tests/tool.spec.ts | 169 | create |
| session | packages/dsh-chat-artifacts/tests/tool.spec.ts | 190 | create |
| session | packages/dsh-chat-artifacts/tests/tool.spec.ts | 191 | create |
| session | packages/dsh-chat-artifacts/tests/tool.spec.ts | 208 | create |
| session | packages/dsh-chat-artifacts/tests/tool.spec.ts | 287 | create |
| session | packages/dsh-desktop-compat/src/capability-request.ts | 57 | get |
| session | packages/dsh-desktop-compat/src/conversation-import-route.ts | 99 | create |
| session | packages/dsh-desktop-compat/src/conversation-import-route.ts | 231 | get |
| session | packages/dsh-desktop-compat/src/conversation-import-route.ts | 251 | get |
| session | packages/dsh-desktop-compat/src/conversation-import-route.ts | 284 | get |
| session | packages/dsh-desktop-compat/src/encrypted-sync-scope.ts | 35 | get |
| session | packages/dsh-desktop-compat/src/mcp-sync/authorization.ts | 19 | get |
| session | packages/dsh-desktop-compat/src/session-checkpoint-recovery.ts | 55 | get |
| session | packages/dsh-desktop-compat/src/session-checkpoint-recovery.ts | 67 | get |
| session | packages/dsh-desktop-compat/src/session-title-checkpoint.ts | 16 | get |
| session | packages/dsh-desktop-compat/src/session-title-checkpoint.ts | 18 | get |
| session | packages/dsh-desktop-compat/tests/conversation-import-route.spec.ts | 82 | get |
| session | packages/dsh-desktop-compat/tests/conversation-import-route.spec.ts | 161 | get |
| session | packages/dsh-desktop-compat/tests/fixtures/mock-acp-server.mjs | 132 | get |
| session | packages/dsh-desktop-compat/tests/fixtures/mock-acp-server.mjs | 149 | get |
| session | packages/dsh-desktop-compat/tests/fixtures/mock-acp-server.mjs | 158 | get |
| session | packages/dsh-doc-ingest/src/host/media-tools.ts | 273 | get |
| session | packages/dsh-live-stats/tests/projection.spec.ts | 33 | create |
| session | packages/dsh-memory/src/index.ts | 247 | list |
| session | packages/dsh-mode-switcher/src/client/mode-controller.ts | 114 | create |
| session | packages/dsh-mode-switcher/src/client/runtime-adapter.ts | 26 | create |
| session | packages/dsh-personal-prompt/src/index.ts | 117 | get |
| session | packages/dsh-privacy-shield/tests/sdk-privacy.spec.ts | 33 | create |
| session | packages/dsh-remote-web-ui/src/mobile-api-secure.ts | 412 | create |
| session | packages/dsh-remote-web-ui/src/mobile-api-secure.ts | 446 | list |
| session | packages/dsh-remote-web-ui/src/mobile-api-secure.ts | 520 | prompt |
| session | packages/dsh-remote-web-ui/src/mobile/views/SessionListView.tsx | 10 | create |
| session | packages/dsh-remote-web-ui/tests/mobile-gateway-peer.spec.ts | 21 | list |
| session | packages/dsh-task-board/src/client/index.ts | 163 | create |
| session | packages/dsh-task-board/src/core/execution.ts | 321 | create |
| session | packages/dsh-task-board/src/core/worktree-execution.ts | 288 | subscribe |
| session | packages/dsh-task-board/src/core/worktree-execution.ts | 290 | prompt |
| session | packages/dsh-task-board/src/core/worktree-execution.ts | 390 | subscribe |
| session | packages/dsh-user-scope/src/index.ts | 383 | list |
| session | packages/dsh-user-scope/tests/lifecycle.spec.ts | 77 | create |
| session | packages/dsh-user-scope/tests/lifecycle.spec.ts | 103 | create |
| session | packages/dsh-user-scope/tests/lifecycle.spec.ts | 121 | create |
| session | packages/dsh-utility-kit/src/index.ts | 18 | get |
| session | packages/dsh-value-mode/src/core/state.ts | 44 | get |
| session | scripts/dsh-candidate-execution.mjs | 91 | get |
| session | scripts/dsh-candidate-execution.mjs | 160 | subscribe |
| session | scripts/dsh-candidate-execution.mjs | 161 | prompt |
| slot | packages/dsh-agent-inbox/src/client/Panel.tsx | 468 | conversation.session.header.actions |
| slot | packages/dsh-agent-inbox/src/client/Panel.tsx | 473 | sidebar.footer.action |
| slot | packages/dsh-agent-inbox/src/client/Panel.tsx | 480 | web-ui.plugin.item |
| slot | packages/dsh-aionui-panel/src/client/index.ts | 185 | conversation.input.left |
| slot | packages/dsh-aionui-panel/src/client/index.ts | 198 | conversation.input.dock |
| slot | packages/dsh-aionui-panel/src/client/native-browser.tsx | 49 | sidebar.right.pane.tab |
| slot | packages/dsh-aionui-panel/src/client/native-browser.tsx | 123 | conversation.input.left |
| slot | packages/dsh-aionui-panel/src/client/native-panels.tsx | 72 | sidebar.right.pane.tab |
| slot | packages/dsh-chat-artifacts/src/client/index.ts | 51 | conversation.chat.assistant-actions |
| slot | packages/dsh-chat-artifacts/src/client/index.ts | 54 | shell.overlay |
| slot | packages/dsh-chat-artifacts/src/client/index.ts | 58 | sidebar.footer.action |
| slot | packages/dsh-chat-artifacts/src/client/index.ts | 62 | conversation.chat.node |
| slot | packages/dsh-chat-artifacts/src/client/index.ts | 65 | tool.call.toolview |
| slot | packages/dsh-chat-artifacts/src/client/index.ts | 70 | conversation.chat.turnTail |
| slot | packages/dsh-chat-artifacts/src/client/index.ts | 75 | conversation.chat.markdown.fence |
| slot | packages/dsh-checkpoints/src/client/index.ts | 46 | conversation.chat.turnTail |
| slot | packages/dsh-checkpoints/src/client/index.ts | 49 | conversation.session.panel.section |
| slot | packages/dsh-checkpoints/src/client/index.ts | 56 | conversation.session.panel.section.actions |
| slot | packages/dsh-council/src/client/index.ts | 10 | conversation.chat.commandview |
| slot | packages/dsh-council/src/client/index.ts | 13 | conversation.input.dock |
| slot | packages/dsh-data-location/src/client/Panel.tsx | 242 | web-ui.plugin.item |
| slot | packages/dsh-doc-ingest/src/client/index.ts | 10 | conversation.chat.turnTail |
| slot | packages/dsh-git-graph/src/client/index.ts | 87 | conversation.input.left |
| slot | packages/dsh-im-hub/src/client/index.ts | 25 | web-ui.plugin.item |
| slot | packages/dsh-live-stats/src/client/index.ts | 85 | web-ui.plugin.item |
| slot | packages/dsh-live-stats/src/client/index.ts | 95 | conversation.composer.dock |
| slot | packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 477 | sidebar.right.pane.tab |
| slot | packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 490 | web-ui.plugin.item |
| slot | packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 494 | conversation.hero.frame |
| slot | packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 497 | conversation.input.model.options |
| slot | packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 506 | conversation.input.model.pane |
| slot | packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 515 | model-preferences.menu.options |
| slot | packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 524 | model-preferences.menu.pane |
| slot | packages/dsh-llm-antigravity/src/client/SettingsCard.tsx | 533 | conversation.input.right |
| slot | packages/dsh-memory/src/client/index.ts | 78 | web-ui.plugin.item |
| slot | packages/dsh-memory/src/client/index.ts | 89 | shell.overlay |
| slot | packages/dsh-memory/src/client/index.ts | 97 | conversation.session.panel.section |
| slot | packages/dsh-memory/src/client/index.ts | 104 | conversation.session.panel.section.actions |
| slot | packages/dsh-memory/src/client/index.ts | 109 | sidebar.right.tab.files.actions |
| slot | packages/dsh-mode-switcher/src/client/index.ts | 34 | conversation.session.header.actions |
| slot | packages/dsh-model-preferences/src/client/index.ts | 143 | settings.models.footer |
| slot | packages/dsh-model-preferences/src/client/index.ts | 203 | conversation.input.model |
| slot | packages/dsh-particle-theme/src/client/index.ts | 81 | web-ui.plugin.item |
| slot | packages/dsh-personal-prompt/src/client/index.ts | 53 | web-ui.plugin.item |
| slot | packages/dsh-pet/src/client/index.ts | 134 | web-ui.plugin.item |
| slot | packages/dsh-privacy-shield/src/client/index.ts | 53 | settings.section |
| slot | packages/dsh-privacy-shield/src/client/index.ts | 56 | conversation.composer.dock |
| slot | packages/dsh-privacy-shield/src/client/index.ts | 61 | conversation.hero.options |
| slot | packages/dsh-release-plugin-adapter/src/client/adapter.tsx | 86 | settings.section |
| slot | packages/dsh-release-plugin-adapter/src/client/adapter.tsx | 90 | conversation.composer.dock |
| slot | packages/dsh-remote-web-ui/src/client/index.ts | 121 | conversation.session.header.actions |
| slot | packages/dsh-remote-web-ui/src/client/index.ts | 142 | sidebar.remote |
| slot | packages/dsh-remote-web-ui/src/client/index.ts | 168 | sidebar.footer.action |
| slot | packages/dsh-remote-web-ui/src/client/index.ts | 194 | web-ui.plugin.item |
| slot | packages/dsh-task-board/src/client/index.ts | 118 | web-ui.plugin.item |
| slot | packages/dsh-tool-describe-image/src/client/index.ts | 96 | web-ui.plugin.item |
| slot | packages/dsh-value-mode/src/client/index.ts | 238 | web-ui.plugin.item |
| slot | packages/dsh-value-mode/src/client/index.ts | 261 | conversation.session.header.actions |
| slot | packages/dsh-web-ui-settings/src/client/ComposerDeliveryMenu.tsx | 105 | conversation.input.right |
| slot | packages/dsh-web-ui-settings/src/client/ComposerDeliveryMenu.tsx | 118 | conversation.input.dock |
| slot | packages/dsh-web-ui-settings/src/client/EncryptedSyncCard.tsx | 98 | conversation.input.dock |
| slot | packages/dsh-web-ui-settings/src/client/desktop-native-settings.tsx | 271 | settings.section |
| slot | packages/dsh-web-ui-settings/src/client/desktop-native-settings.tsx | 276 | settings.section |
| slot | packages/dsh-web-ui-settings/src/client/desktop-native-settings.tsx | 283 | settings.section |
| slot | packages/dsh-web-ui-settings/src/client/desktop-native-settings.tsx | 291 | settings.section.icon |
| slot | packages/dsh-web-ui-settings/src/client/desktop-native-settings.tsx | 294 | settings.section.icon |
| slot | packages/dsh-web-ui-settings/src/client/desktop-preset-navigation.ts | 11 | conversation.input.right |
| slot | packages/dsh-web-ui-settings/src/client/index.ts | 262 | web-ui.plugin.item |
| slot | packages/dsh-web-ui-settings/src/client/index.ts | 267 | settings.section |
| slot | packages/dsh-web-ui-settings/src/client/index.ts | 275 | settings.section |
| slot | packages/dsh-web-ui-settings/src/client/index.ts | 284 | plugins.row.config |
| slot | packages/dsh-web-ui-settings/src/client/index.ts | 287 | web-ui.plugin.item |
| slot | packages/dsh-web-ui-settings/src/client/index.ts | 298 | settings.models.footer |
| slot | packages/dsh-web-ui-settings/src/client/index.ts | 311 | settings.models.footer |
| slot | packages/dsh-web-ui-settings/src/client/index.ts | 317 | sidebar.footer.action |
| slot | packages/dsh-web-ui-settings/src/client/index.ts | 332 | root |
| slot | packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts | 117 | conversation.input.left |
| slot | packages/dsh-web-ui-settings/src/client/work-mode/StarterPromptDock.tsx | 36 | conversation.input.dock |
| slot | packages/dsh-win-control/src/client/index.ts | 27 | conversation.input.left |
| slot | packages/dsh-win-control/src/client/index.ts | 35 | conversation.input.model.options |
| slot | packages/dsh-win-control/src/client/index.ts | 43 | model-preferences.menu.options |
| slot | packages/dsh-win-control/src/client/index.ts | 51 | web-ui.plugin.item |
| slot | packages/nbfast/src/client/index.ts | 27 | web-ui.plugin.item |
| slot | packages/nbfast/src/client/index.ts | 35 | conversation.composer.dock |
| slot | packages/skins/skin-center/src/client/index.ts | 104 | web-ui.plugin.item |
| slot | packages/skins/skin-center/src/client/index.ts | 112 | settings.section |
| workspace | apps/dsh-desktop/src/conversation-import/session-bridge.mjs | 211 | list |
| workspace | apps/dsh-desktop/src/conversation-import/session-bridge.mjs | 221 | create |
| workspace | apps/dsh-desktop/src/conversation-import/session-bridge.mjs | 222 | create |
| workspace | apps/dsh-desktop/src/conversation-import/session-bridge.mjs | 320 | create |
| workspace | gallery/bundles.js | 7 | list |
| workspace | gallery/bundles.js | 13 | list |
| workspace | packages/dsh-checkpoints/src/host/service.ts | 100 | list |
| workspace | packages/dsh-local-search/src/host/service.ts | 103 | list |
| workspace | packages/dsh-local-search/src/host/service.ts | 112 | list |
| workspace | packages/dsh-local-search/src/host/service.ts | 323 | list |
| workspace | packages/dsh-remote-web-ui/src/mobile-api-secure.ts | 382 | list |
| workspace | packages/dsh-remote-web-ui/src/mobile/views/WorkspaceView.tsx | 4 | list |
| workspace | packages/dsh-remote-web-ui/tests/mobile-gateway-peer.spec.ts | 22 | list |
| workspace | packages/dsh-web-ui-settings/src/client/ProjectDialog.tsx | 63 | create |
| workspace | packages/skins/ths/src/client/index.ts | 175 | list |
| workspace | packages/skins/trading/src/client/index.ts | 328 | list |
