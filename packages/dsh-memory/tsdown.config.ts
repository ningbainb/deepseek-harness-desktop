import { clientBundle } from '../../shared/tsdown.client.ts'

export default clientBundle('@ningbainb/dsh-memory', ['src/index.ts'], {
  lib: { entry: {
    index: 'src/index.ts',
    'memory-sqlite-endpoint': 'src/host/memory-sqlite-endpoint.ts',
    'sqlite-worker-runtime': 'src/host/sqlite-worker-runtime.ts',
  } },
  libExternal: [
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-client-store',
    '@deepseek-ai/dsh-client-ui-settings',
    '@deepseek-ai/dsh-client-ui-slots',
    '@deepseek-ai/dsh-host-webserver',
    '@deepseek-ai/dsh-scope',
    '@deepseek-ai/dsh-session',
    '@deepseek-ai/dsh-settings',
    '@deepseek-ai/dsh-system-prompt',
    '@deepseek-ai/dsh-tools',
    '@deepseek-ai/dsh-workspace',
    '@deepseek-ai/schemastery',
    '@ningbainb/dsh-user-scope',
    'schemastery',
  ],
})
