import { clientBundle } from '../../shared/tsdown.client.ts'

export default clientBundle('@ningbainb/dsh-client-ui-model-preferences', ['src/index.ts'], {
  libExternal: ['@deepseek-ai/dsh-settings', '@deepseek-ai/schemastery', 'schemastery'],
})
