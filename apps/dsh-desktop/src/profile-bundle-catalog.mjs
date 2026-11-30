export const BUILTIN_BUNDLES = Object.freeze([
  '@deepseek-ai/dsh-base',
  '@linxin666/dsh-desktop-compat',
  '@deepseek-ai/dsh-web-app',
  '@linxin666/dsh-desktop-client-hmr',
  '@linxin666/dsh-value-mode',
  'dsh-better-sidebar',
  '@linxin666/dsh-web-all',
  // The Desktop pins a newer Skill Center than the aggregate release. Mount
  // it directly so the profile cannot silently keep only the dependency
  // bytes while omitting its host routes and browser entry.
  '@linxin666/dsh-client-ui-skill-explorer',
  'dsh-agent-plugins-market',
  '@linxin666/dsh-client-ui-model-capabilities',
  '@linxin666/dsh-usage',
  '@linxin666/dsh-session-archive',
  '@tencent-connect/dsh-qqbot',
  'reasoning-slider',
  '@local/dsh-prompt-pilot',
  'dsh-dafeiyu-pet',
  'dsh-builtin-browser',
  '@linxin666/dsh-release-plugin-adapter',
  'dsh-context',
  'dsh-context-memory',
  'dsh-prompt-customizer',
])

export const AGENT_TEAM_RUNTIME_PACKAGES = Object.freeze([
  '@deepseek-ai/dsh-agent-team',
  '@deepseek-ai/dsh-tool-agent-team',
  '@deepseek-ai/dsh-client-ui-agent-team',
].toSorted())

// Packages expanded by @linxin666/dsh-web-ui-all. Older desktop profiles
// listed some of these as top-level bundles as well, which makes Cordis
// register their patch ids twice. Keep the packages installed for the
// aggregate's dependency graph, but migrate the duplicate bundle entries
// away whenever the desktop profile is refreshed.
export const AGGREGATED_BUNDLES = Object.freeze([
  '@linxin666/dsh-client-ui-aionui-panel',
  '@linxin666/dsh-client-ui-community-plugins',
  '@linxin666/dsh-chat-recovery',
  '@linxin666/dsh-client-ui-git-graph',
  '@linxin666/dsh-desktop-launcher',
  '@linxin666/dsh-client-ui-plugin-manager',
  '@linxin666/dsh-client-ui-skin-center',
  '@linxin666/dsh-client-ui-task-board',
  '@linxin666/dsh-client-ui-web-ui-settings',
  '@linxin666/dsh-liangshen',
  '@linxin666/dsh-live-stats',
  '@ningbainb/dsh-memory',
  '@ningbainb/dsh-local-search',
  '@ningbainb/dsh-checkpoints',
  '@linxin666/dsh-client-ui-model-preferences',
  '@linxin666/dsh-pet',
  '@linxin666/dsh-remote-web-ui',
  '@ningbainb/dsh-data-location',
  '@ningbainb/dsh-agent-inbox',
  '@ningbainb/dsh-llm-antigravity',
  '@ningbainb/dsh-personal-prompt',
  '@linxin666/dsh-skins',
  '@linxin666/dsh-ssh',
  '@linxin666/dsh-tool-describe-image',
  '@ningbainb/dsh-chat-artifacts',
  '@ningbainb/dsh-user-scope',
  '@ningbainb/dsh-win-control',
  '@ningbainb/dsh-privacy-shield',
  '@ningbainb/dsh-fast-ops',
  '@ningbainb/dsh-doc-ingest',
  '@ningbainb/dsh-im-hub',
].toSorted())

// Built-in Skin Center v2 catalog ids. These are deliberately ids, not
// package names: Skin Center v2 serves their assets from its own skins/ tree.
export const BUILTIN_SKIN_IDS = Object.freeze([
  'blue-fantasy',
  'cyber-night',
  'dragon-heir',
  'furina',
  'harbor',
  'maid-atelier',
  'matrix',
  'miku',
  'minecraft',
  'mint',
  'summer-liquid-glass',
  'trading',
  'whale-mom',
  'whale-song',
  'xp',
].toSorted())

// Desktop-owned packages supplied to another bundle's composition instead of
// mounted as top-level bundles. Old top-level rows must still be migrated away.
export const DEPENDENCY_ONLY_BUNDLES = Object.freeze([
  '@linxin666/dsh-client-ui-mode-switcher',
  '@linxin666/dsh-particle-theme',
  '@linxin666/dsh-web-ui-all',
].toSorted())
