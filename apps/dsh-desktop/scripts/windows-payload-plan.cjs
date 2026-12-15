const { createRequire } = require('node:module')
const { dirname, join, relative } = require('node:path')
const { lstat, mkdir, readFile, writeFile } = require('node:fs/promises')

// The package collector filters directories named "test". Here that name
// denotes parsers for Unicode data, statically imported by the shipped SDK.
const iconFiles = new Set(['components.js', 'missing.js', 'name.js', 'parse.js', 'similar.js', 'tree.js', 'variations.js'])
function iconParser(path) {
  const prefix = '@iconify/utils/lib/emoji/test/'
  return path.startsWith(prefix) && iconFiles.has(path.slice(prefix.length))
}

async function restoreIconParsers(root, files) {
  const pkg = join(root, '@iconify/utils')
  if (!files.has(join(pkg, 'lib/index.js')) || !files.has(join(pkg, 'package.json'))) return
  const manifest = JSON.parse(await readFile(join(pkg, 'package.json'), 'utf8'))
  if (manifest.name !== '@iconify/utils' || manifest.version !== '3.1.4') return
  if ([...iconFiles].every(file => files.has(join(pkg, 'lib/emoji/test', file)))) return
  const sidebar = createRequire(require.resolve('dsh-better-sidebar/package.json'))
  const source = dirname(createRequire(sidebar.resolve('mermaid')).resolve('@iconify/utils'))
  const origin = JSON.parse(await readFile(join(source, '../package.json'), 'utf8'))
  if (origin.name !== manifest.name || origin.version !== manifest.version
    || !(await readFile(join(source, 'index.js'))).equals(await readFile(join(pkg, 'lib/index.js')))) {
    throw new Error('Icon parser source differs from the staged runtime')
  }
  let dst = join(pkg, 'lib')
  for (const dir of ['emoji', 'test']) {
    dst = join(dst, dir)
    await mkdir(dst).catch(error => { if (error.code !== 'EEXIST') throw error })
    if (!(await lstat(dst)).isDirectory()) throw new Error('Icon parser destination must be a physical directory')
  }
  for (const file of iconFiles) {
    const path = join(dst, file)
    if (!files.has(path)) await writeFile(path, await readFile(join(source, 'emoji/test', file)), { flag: 'wx' })
  }
}

// Plan removals only for reviewed versions with a known runtime entry and
// consumer. Never infer support from a filename extension alone.
async function windowsPayloadPlan(root, files, target) {
  const plan = new Map()
  if (target.platform !== 'win32' || target.arch !== 'x64') return plan
  const paths = new Set(files)
  await restoreIconParsers(root, paths)
  const manifests = files.filter(path => /(?:^|\/node_modules\/)(?:@[^/]+\/)?[^/]+\/package\.json$/u
    .test(relative(root, path).replaceAll('\\', '/')))
  const packages = new Map()
  const users = new Map()
  for (let i = 0; i < manifests.length; i += 12) {
    const rows = await Promise.all(manifests.slice(i, i + 12).map(async path => {
      try { return [dirname(path), JSON.parse(await readFile(path, 'utf8'))] }
      catch (error) {
        if (error instanceof SyntaxError || error.code === 'ENOENT') return
        throw error
      }
    }))
    for (const row of rows) {
      if (!row || !row[1] || typeof row[1] !== 'object') return plan
      const [dir, pkg] = row
      packages.set(dir, pkg)
      for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
        for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
          const alias = typeof spec === 'string' && /^npm:((?:@[^/]+\/)?[^@]+)/u.exec(spec)
          for (const key of alias ? [name, alias[1]] : [name]) {
            if (!users.has(key)) users.set(key, new Set())
            users.get(key).add(dir)
          }
        }
      }
    }
  }
  function pinned(name, version, ...required) {
    const dir = join(root, name)
    const pkg = packages.get(dir)
    return pkg?.name === name && pkg.version === version && required.every(p => paths.has(join(dir, p)))
  }
  function sole(name, owner, version) {
    return users.get(name)?.size === 1 && users.get(name).has(join(root, owner)) && pinned(owner, version)
  }
  // These packages also ship standalone browser/CDN bundles. The desktop
  // consumers import the Node entrypoints. Keep workers, fonts and WASM data.
  const lark = pinned('@larksuiteoapi/node-sdk', '1.77.0', 'lib/index.js')
    && packages.get(join(root, '@larksuiteoapi/node-sdk')).main === './lib/index.js'
    && sole('@larksuiteoapi/node-sdk', '@ningbainb/dsh-im-hub', '0.1.0')
  const pdfLib = pinned('@cantoo/pdf-lib', '2.11.1', 'cjs/index.js', 'es/index.js')
    && sole('@cantoo/pdf-lib', '@ningbainb/dsh-doc-ingest', '0.1.0')
  const fontkit = pinned('@pdf-lib/fontkit', '1.1.1', 'dist/fontkit.umd.js', 'dist/fontkit.es.js')
    && sole('@pdf-lib/fontkit', '@ningbainb/dsh-doc-ingest', '0.1.0')
  const zipJs = pinned('@zip.js/zip.js', '2.25.1', 'index.js', 'index.cjs', 'dist/zip-module.wasm',
    'dist/zip-web-worker.js', 'dist/zip-web-worker-native.js')
    && sole('@zip.js/zip.js', '@ningbainb/dsh-utility-kit', '0.1.0')
  const worker = join(root, '@ningbainb/nbfast/lib/table-analysis-worker.js')
  const duck = pinned('@duckdb/duckdb-wasm', '1.32.0', 'dist/duckdb-node-blocking.cjs', 'dist/duckdb-node-mvp.worker.cjs', 'dist/duckdb-mvp.wasm')
    && sole('@duckdb/duckdb-wasm', '@ningbainb/nbfast', '0.1.0') && paths.has(worker)
    && await readFile(worker, 'utf8').then(text => ['blocking', 'dist/duckdb-mvp.wasm', 'dist/duckdb-node-mvp.worker.cjs']
      .every(name => text.includes('@duckdb/duckdb-wasm/' + name)) && !/duckdb-(?:browser|node-eh|eh|coi)/u.test(text))
  const pdf = pinned('@hyzyla/pdfium', '3.0.0', 'dist/index.esm.js', 'dist/pdfium.wasm')
    && sole('@hyzyla/pdfium', '@ningbainb/dsh-doc-ingest', '0.1.0')
  const diagram = pinned('mermaid', '11.17.0', 'dist/mermaid.core.mjs')
    && sole('mermaid', 'dsh-better-sidebar', '0.24.1')
    && pinned('@mermaid-js/parser', '1.2.1', 'dist/mermaid-parser.core.mjs')
    && sole('@mermaid-js/parser', 'mermaid', '11.17.0')
  const zip = pinned('@electron-internal/extract-zip', '1.0.5', 'index.win32-x64-msvc.node')
  for (const file of files) {
    const path = relative(root, file).replaceAll('\\', '/')
    if ((lark && path === '@larksuiteoapi/node-sdk/es/index.js')
      || (pdfLib && /^@cantoo\/pdf-lib\/dist\/pdf-lib(?:\.esm)?(?:\.min)?\.js$/u.test(path))
      || (fontkit && /^@pdf-lib\/fontkit\/dist\/fontkit\.(?:es|umd)\.min\.js$/u.test(path))
      || (zipJs && /^@zip\.js\/zip\.js\/dist\/zip(?:-(?:core|core-external|fs|fs-core|fs-core-external|fs-external|fs-native|legacy|native))?(?:\.min)?\.js$/u.test(path))) {
      plan.set(file, 'unused-distribution-bundle')
      continue
    }
    if (duck && /^@duckdb\/duckdb-wasm\/dist\/duckdb-(?:(?:coi|eh)\.wasm|node-eh\.worker\.cjs|browser(?:-blocking\.[cm]js|-(?:coi(?:\.pthread)?|eh|mvp)\.worker\.js|\.mjs|\.cjs))$/u.test(path)) {
      plan.set(file, 'unused-duckdb-variant')
    } else if (pdf && /^@hyzyla\/pdfium\/dist\/(?:index\.esm\.base64|pdfium\.wasm\.base64-B7PS-qOK)\.js$/u.test(path)) {
      plan.set(file, 'unused-inline-pdfium')
    } else if (diagram && /^(?:mermaid|@mermaid-js\/parser)\/dist\/(?:mermaid(?:\.min)?\.js|mermaid(?:-parser)?\.esm(?:\.min)?\.mjs|chunks\/mermaid(?:-parser)?\.esm(?:\.min)?\/[^/]+\.mjs)$/u.test(path)) {
      plan.set(file, 'unused-mermaid-bundle')
    } else if (zip && /^@electron-internal\/extract-zip\/index\.(?:darwin-universal|linux-[\w-]+|win32-arm64-msvc)\.node$/u.test(path)) {
      plan.set(file, 'foreign-native-binary')
    } else if (path.endsWith('.tsbuildinfo')) {
      plan.set(file, 'typescript-build-cache')
    } else if (/(?:^|\/node_modules\/)koffi\/(?:src|vendor)\/.+\.(?:cc|cpp|h|hpp)$/u.test(path)) {
      const pkg = packages.get(join(root, path.split(/\/(?:src|vendor)\//u)[0]))
      if (pkg?.name === 'koffi' && ['3.1.1', '3.1.4'].includes(pkg.version)) plan.set(file, 'native-build-source')
    }
  }
  return plan
}

module.exports = { windowsPayloadPlan, iconParser }
