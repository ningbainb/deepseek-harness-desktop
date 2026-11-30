import { createRequire } from 'node:module'
import { desktopFamilyPackage } from './desktop-package-identity.mjs'

export const BUILTIN_BUNDLES = Object.freeze([
  '@deepseek-ai/dsh-base',
  '@ningbainb/dsh-desktop-compat',
  '@deepseek-ai/dsh-web-app',
  '@ningbainb/dsh-desktop-client-hmr',
  '@ningbainb/dsh-value-mode',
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
  '@ningbainb/dsh-release-plugin-adapter',
  'dsh-context',
  'dsh-context-memory',
  'dsh-prompt-customizer',
])

export const AGENT_TEAM_RUNTIME_PACKAGES = Object.freeze([
  '@deepseek-ai/dsh-agent-team',
  '@deepseek-ai/dsh-tool-agent-team',
  '@deepseek-ai/dsh-client-ui-agent-team',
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
  '@ningbainb/dsh-client-ui-mode-switcher',
  '@linxin666/dsh-particle-theme',
  '@ningbainb/dsh-web-ui-all',
  '@ningbainb/ningbainbdsh',
].toSorted())

// Legacy child packages can still appear as top-level bundles in old profiles.
// The generated aggregate dependencies already enumerate those exact identities.
const legacyFamily = createRequire(import.meta.url)('@ningbainb/dsh-web-ui-all/package.json')
export const AGGREGATED_BUNDLES = Object.freeze([...new Set(Object.keys(legacyFamily.dependencies).map(desktopFamilyPackage))]
  .filter(name => !DEPENDENCY_ONLY_BUNDLES.includes(name)).toSorted())
