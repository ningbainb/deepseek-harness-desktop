import { clientBundle } from '../../shared/tsdown.client.ts'
import { bundlePictographPlugin } from '../../shared/bundle-pictographs.ts'

export default clientBundle('@ningbainb/dsh-desktop-compat', [
  'src/index.ts',
  'src/recovery.ts',
  'src/session-recovery.ts',
  'src/available-workspace-directory.ts',
  'src/workflow-compat/engine.mjs',
  'src/workflow-compat/workflow.mjs',
  'src/workflow-compat/ralph.mjs',
  'src/workspace-file-open-policy.ts',
], {
  lib: { plugins: [bundlePictographPlugin('index.js')] },
  libExternal: [
    /^dsh-legacy-/u,
    '@deepseek-ai/dsh-agent',
    '@deepseek-ai/dsh-scope',
    '@deepseek-ai/dsh-tools',
  ],
})
