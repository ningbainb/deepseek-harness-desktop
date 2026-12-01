import { clientBundle } from '../../shared/tsdown.client.ts'

export default clientBundle('@ningbainb/nbfast', ['src/index.ts'], {
  lib: { entry: { index: 'src/index.ts', 'table-analysis-worker': 'src/host/table-analysis-worker.ts' } },
  libExternal: ['@ast-grep/napi', /^@ast-grep\/lang-/u, /^@duckdb\/duckdb-wasm(?:\/|$)/u,
    'apache-arrow', 'hyparquet', 'hyparquet-compressors', 'ignore', 'saxes', 'yauzl'],
})
