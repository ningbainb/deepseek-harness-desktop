import { clientBundle } from '../../shared/tsdown.client.ts'

export default clientBundle('@ningbainb/dsh-utility-kit', ['src/index.ts', 'src/parse-worker.ts'], {
  hostPhase: true,
  libExternal: [/^@deepseek-ai\//, '@zip.js/zip.js', 'epub-gen-memory', 'fflate', 'qrcode', /^zxing-wasm(?:\/|$)/],
  lib: { entry: { index: 'src/index.ts', 'parse-worker': 'src/parse-worker.ts' } },
})
