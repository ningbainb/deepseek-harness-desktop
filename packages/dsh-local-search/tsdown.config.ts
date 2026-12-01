import { clientBundle } from '../../shared/tsdown.client.ts'

export default clientBundle('@ningbainb/dsh-local-search', ['src/index.ts'], {
  hostPhase: true,
  lib: { entry: {
    index: 'src/index.ts',
    'search-worker-endpoint': 'src/host/search-worker-endpoint.ts',
    'sqlite-worker-runtime': 'src/host/sqlite-worker-runtime.ts',
  } },
})
