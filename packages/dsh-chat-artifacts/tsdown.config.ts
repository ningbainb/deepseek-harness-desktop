import { clientBundle } from '../../shared/tsdown.client.ts'
import { bundlePictographPlugin } from '../../shared/bundle-pictographs.ts'

const renderers = ['markmap', 'echarts', 'excalidraw'] as const
const unusedExcalidrawFeature = '\0dsh-excalidraw-unavailable:'
const offlineExcalidraw = {
  name: 'dsh-excalidraw-offline-export',
  resolveId(source: string, importer: string | undefined) {
    if (!importer?.replace(/\\/g, '/').includes('/@excalidraw/excalidraw/dist/prod/')) return
    // The diagram viewer only exports local vector shapes using system fonts.
    // Editor locale loading and font subsetting are outside this bundle.
    if (/^\.\/locales\/(?!en-)/u.test(source) || /^\.\/subset-(?:shared|worker)\.chunk\.js$/u.test(source)) {
      return unusedExcalidrawFeature + source
    }
  },
  load(id: string) {
    if (id.startsWith(unusedExcalidrawFeature)) return 'export default Object.freeze({})'
  },
}

export default clientBundle(
  '@ningbainb/dsh-chat-artifacts',
  ['src/index.ts', 'src/invariant.ts'],
  {
    lib: { entry: {
      index: 'src/index.ts',
      invariant: 'src/invariant.ts',
      'private-app-endpoint': 'src/host/private-app-endpoint.ts',
      'sqlite-worker-runtime': 'src/host/sqlite-worker-runtime.ts',
    } },
    clientOnlyBundle: ['fflate'],
    companions: renderers.map(kind => ({
      name: `${kind}-renderer`, entry: { [`${kind}-renderer`]: `src/client/${kind}-renderer.ts` },
      outDir: 'lib', format: kind === 'excalidraw' ? 'esm' : 'iife',
      platform: 'browser', target: 'es2022', fixedExtension: false,
      dts: false, clean: false, minify: true, failOnWarn: true,
      outputOptions: { codeSplitting: false, entryFileNames: `${kind}-renderer.js` },
      define: {
        'process.env.NODE_ENV': '"production"',
        ...(kind === 'excalidraw' ? {
          'import.meta.env.MODE': '"production"',
        } : {}),
      },
      plugins: [
        ...(kind === 'excalidraw' ? [offlineExcalidraw] : []),
        ...(kind === 'echarts' ? [] : [bundlePictographPlugin(`${kind}-renderer.js`)]),
      ],
      deps: { alwaysBundle: [/.*/], onlyBundle: false },
    })),
    libExternal: [
      '@deepseek-ai/dsh-system-prompt',
      '@deepseek-ai/dsh-tools',
    ],
  },
)
