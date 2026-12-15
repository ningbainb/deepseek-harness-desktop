import { clientBundle } from '../../shared/tsdown.client.ts'
import { bundlePictographPlugin, escapeTemplateLineEnds } from '../../shared/bundle-pictographs.ts'

const renderers = ['markmap', 'echarts', 'excalidraw'] as const
// The iframe bundles are self-contained. Audit their transitive imports so a
// new dependency cannot silently enlarge or change an offline renderer.
const rendererDependencies = {
  echarts: [
    'echarts', 'tslib', 'zrender',
  ],
  markmap: [
    'd3', 'd3-array', 'd3-brush', 'd3-color', 'd3-dispatch', 'd3-drag', 'd3-ease', 'd3-interpolate',
    'd3-path', 'd3-scale', 'd3-scale-chromatic', 'd3-selection', 'd3-shape', 'd3-timer', 'd3-transition',
    'd3-zoom', 'entities', 'internmap', 'linkify-it', 'markdown-it', 'markdown-it-ins',
    'markdown-it-mark', 'markdown-it-sub', 'markdown-it-sup', 'markmap-common', 'markmap-html-parser',
    'markmap-lib', 'markmap-view', 'mdurl', 'punycode.js', 'uc.micro',
  ],
  excalidraw: [
    '@babel/runtime', '@braintree/sanitize-url', '@excalidraw/excalidraw', '@excalidraw/laser-pointer',
    '@excalidraw/markdown-to-text', '@excalidraw/mermaid-to-excalidraw', '@floating-ui/core',
    '@floating-ui/dom', '@floating-ui/react-dom', '@floating-ui/utils', '@iconify/utils',
    '@mermaid-js/parser', '@radix-ui/primitive', '@radix-ui/react-arrow', '@radix-ui/react-collection',
    '@radix-ui/react-compose-refs', '@radix-ui/react-context', '@radix-ui/react-direction',
    '@radix-ui/react-dismissable-layer', '@radix-ui/react-focus-guards', '@radix-ui/react-focus-scope',
    '@radix-ui/react-id', '@radix-ui/react-popover', '@radix-ui/react-popper', '@radix-ui/react-portal',
    '@radix-ui/react-presence', '@radix-ui/react-primitive', '@radix-ui/react-roving-focus',
    '@radix-ui/react-slot', '@radix-ui/react-tabs', '@radix-ui/react-use-callback-ref',
    '@radix-ui/react-use-controllable-state', '@radix-ui/react-use-escape-keydown',
    '@radix-ui/react-use-layout-effect', '@radix-ui/react-use-size', '@upsetjs/venn.js', 'aria-hidden',
    'browser-fs-access', 'canvas-roundrect-polyfill', 'clsx', 'cose-base', 'crc-32', 'cytoscape',
    'cytoscape-cose-bilkent', 'cytoscape-fcose', 'd3', 'd3-array', 'd3-axis', 'd3-brush', 'd3-chord',
    'd3-color', 'd3-contour', 'd3-delaunay', 'd3-dispatch', 'd3-drag', 'd3-dsv', 'd3-ease', 'd3-fetch',
    'd3-force', 'd3-format', 'd3-geo', 'd3-hierarchy', 'd3-interpolate', 'd3-path', 'd3-polygon',
    'd3-quadtree', 'd3-random', 'd3-sankey', 'd3-scale', 'd3-scale-chromatic', 'd3-selection', 'd3-shape',
    'd3-time', 'd3-time-format', 'd3-timer', 'd3-transition', 'd3-zoom', 'dagre-d3-es', 'dayjs',
    'dompurify', 'es-toolkit', 'es6-promise-pool', 'fastdom', 'fractional-indexing', 'fuzzy', 'get-nonce',
    'hachure-fill', 'image-blob-reduce', 'internmap', 'jotai', 'jotai-scope', 'katex', 'khroma',
    'layout-base', 'lodash-es', 'lodash.debounce', 'lodash.throttle', 'marked', 'mermaid', 'nanoid',
    'open-color', 'pako', 'path-data-parser', 'perfect-freehand', 'pica', 'png-chunk-text',
    'png-chunks-encode', 'png-chunks-extract', 'points-on-curve', 'points-on-path', 'react', 'react-dom',
    'react-remove-scroll', 'react-remove-scroll-bar', 'react-style-singleton', 'roughjs', 'scheduler',
    'sliced', 'stylis', 'ts-dedent', 'tslib', 'tunnel-rat', 'use-callback-ref', 'use-sidecar',
    'use-sync-external-store', 'uuid', 'zustand',
  ],
}
const unusedExcalidrawFeature = '\0dsh-excalidraw-unavailable:'
const excalidrawProductionPath = '/@excalidraw/excalidraw/dist/prod/'
const upstreamFirebaseConfig = /\bVITE_APP_FIREBASE_CONFIG\s*:\s*(['"`])(?:\\[\s\S]|(?!\1)[^\\])*\1\s*,/u
const offlineExcalidraw = {
  name: 'dsh-excalidraw-offline-export',
  resolveId(source: string, importer: string | undefined) {
    if (!importer?.replace(/\\/g, '/').includes(excalidrawProductionPath)) return
    // The diagram viewer only exports local vector shapes using system fonts.
    // Editor locale loading and font subsetting are outside this bundle.
    if (/^\.\/locales\/(?!en-)/u.test(source) || /^\.\/subset-(?:shared|worker)\.chunk\.js$/u.test(source)) {
      return unusedExcalidrawFeature + source
    }
  },
  load(id: string) {
    if (id.startsWith(unusedExcalidrawFeature)) return 'export default Object.freeze({})'
  },
  transform(code: string, id: string) {
    if (!id.replace(/\\/g, '/').includes(excalidrawProductionPath) || !upstreamFirebaseConfig.test(code)) return
    // The local SVG exporter has no use for the upstream Firebase client.
    return code.replace(upstreamFirebaseConfig, '')
  },
  generateBundle(_options: unknown, bundle: Record<string, { type: string; code?: string }>) {
    const renderer = bundle['excalidraw-renderer.js']
    if (renderer?.type === 'chunk' && renderer.code) {
      renderer.code = escapeTemplateLineEnds(renderer.code, 'excalidraw-renderer.js')
    }
    if (renderer?.type === 'chunk' && /VITE_APP_FIREBASE_CONFIG|\bAIza[A-Za-z0-9_-]{35}\b/u.test(renderer.code ?? '')) {
      throw new Error('Offline diagram renderer contains an upstream Firebase configuration')
    }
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
      deps: { alwaysBundle: [/.*/], onlyBundle: rendererDependencies[kind] },
    })),
    libExternal: [
      '@deepseek-ai/dsh-system-prompt',
      '@deepseek-ai/dsh-tools',
    ],
  },
)
