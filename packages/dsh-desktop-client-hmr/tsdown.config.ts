import { clientBundle } from '../../shared/tsdown.client.ts'

export default clientBundle('@ningbainb/dsh-desktop-client-hmr', ['src/index.ts'], {
  libExternal: ['@deepseek-ai/schemastery'],
})
