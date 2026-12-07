import { clientBundle } from '../../shared/tsdown.client.ts'
import { bundlePictographPlugin } from '../../shared/bundle-pictographs.ts'

export default clientBundle('@ningbainb/dsh-desktop-compat', [
  'src/index.ts',
  'src/recovery.ts',
  'src/session-recovery.ts',
  'src/workspace-file-open-policy.ts',
], {
  lib: { plugins: [bundlePictographPlugin('index.js')] },
  libExternal: [
    '@deepseek-ai/dsh-agent',
    '@deepseek-ai/dsh-scope',
    '@deepseek-ai/dsh-tools',
  ],
})
