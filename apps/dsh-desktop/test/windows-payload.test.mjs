import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, readFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import afterPack from '../scripts/after-pack.cjs'

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'dsh-windows-payload-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'node_modules')
  async function put(path, text = 'fixture') {
    const file = join(root, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, text)
  }
  const pkg = (name, version, dependencies = {}) => put(name + '/package.json', JSON.stringify({ name, version, dependencies }))
  const exists = async path => access(join(root, path)).then(() => true, e => {
    if (e.code === 'ENOENT') return false
    throw e
  })
  return { root, put, pkg, exists }
}

const worker = '@ningbainb/nbfast/lib/table-analysis-worker.js'
const db = '@duckdb/duckdb-wasm'
const files = ['duckdb-node-blocking.cjs', 'duckdb-mvp.wasm', 'duckdb-node-mvp.worker.cjs']
async function database(f) {
  await f.pkg('@ningbainb/nbfast', '0.1.0', { [db]: '1.32.0' })
  await f.pkg(db, '1.32.0')
  await f.put(worker, [db + '/blocking', ...files.slice(1).map(name => db + '/dist/' + name)].join(' '))
  for (const file of [...files, 'duckdb-eh.wasm', 'duckdb-coi.wasm', 'duckdb-browser.mjs', 'future.wasm']) await f.put(db + '/dist/' + file)
}

test('Windows x64 retains the active database, PDF, diagram and archive extraction paths', async t => {
  const f = await fixture(t)
  await database(f)
  await f.pkg('@hyzyla/pdfium', '3.0.0')
  await f.pkg('@ningbainb/dsh-doc-ingest', '0.1.0', { '@hyzyla/pdfium': '3.0.0' })
  await f.pkg('mermaid', '11.17.0', { '@mermaid-js/parser': '1.2.1' })
  await f.pkg('dsh-better-sidebar', '0.24.1', { mermaid: '11.17.0' })
  await f.pkg('@mermaid-js/parser', '1.2.1')
  await f.pkg('@electron-internal/extract-zip', '1.0.5')
  await f.pkg('koffi', '3.1.4')
  const retain = ['@hyzyla/pdfium/dist/index.esm.js', '@hyzyla/pdfium/dist/pdfium.wasm',
    'mermaid/dist/mermaid.core.mjs', 'mermaid/dist/chunks/mermaid.core/pie.mjs',
    '@mermaid-js/parser/dist/mermaid-parser.core.mjs', '@electron-internal/extract-zip/index.win32-x64-msvc.node',
    'koffi/src/koffi/index.js', 'koffi/LICENSE.txt', 'other/src/input.cpp']
  const omit = ['@hyzyla/pdfium/dist/index.esm.base64.js', 'mermaid/dist/mermaid.min.js',
    'mermaid/dist/chunks/mermaid.esm.min/pie.mjs', '@mermaid-js/parser/dist/mermaid-parser.esm.mjs',
    '@electron-internal/extract-zip/index.linux-arm64-gnu.node', 'koffi/src/koffi/input.cpp', 'other/lib/tsconfig.tsbuildinfo']
  for (const file of [...retain, ...omit]) await f.put(file)
  const report = await afterPack.prunePackagedRuntime(f.root)
  assert.equal(report.categories['unused-duckdb-variant'], 3)
  for (const file of [...retain, ...[...files, 'future.wasm'].map(name => db + '/dist/' + name)]) assert.ok(await f.exists(file), file)
  for (const file of omit) assert.equal(await f.exists(file), false, file)
})

test('pruning removes only the Windows CUA helper runtime log in direct and nested installations', async t => {
  const f = await fixture(t)
  const bin = '@deepseek-ai/dsh-cua-windows/native/bin/win-x64/'
  const log = bin + 'dsh-cua-windows.log'
  const omit = [log, 'parent/node_modules/' + log]
  const retain = [bin + 'dsh-cua-windows.exe', bin + 'dsh-cua-windows.exe.config', bin + 'CuaProtocol.dll',
    bin + 'other.log', log + '.1', log.replace('win-x64', 'win-arm64'), log.replace('@deepseek-ai', '@other'), 'other/' + log]
  for (const file of [...omit, ...retain]) await f.put(file)
  const report = await afterPack.prunePackagedRuntime(f.root)
  for (const file of omit) assert.equal(await f.exists(file), false, file)
  for (const file of retain) assert.ok(await f.exists(file), file)
  assert.equal(report.categories['cua-runtime-log'], omit.length)
  assert.equal((await afterPack.prunePackagedRuntime(f.root)).removedFiles, 0)
})

test('unreviewed versions, additional consumers, missing workers or new backends preserve all database variants', async t => {
  for (const change of [
    f => f.pkg(db, '2.0.0'),
    f => f.pkg('other', '1.0.0', { alias: 'npm:@duckdb/duckdb-wasm@1.32.0' }),
    f => rm(join(f.root, db, 'dist', files[2])),
    f => f.put(worker, 'use duckdb-browser.mjs'),
  ]) {
    const f = await fixture(t)
    await database(f)
    await change(f)
    await afterPack.prunePackagedRuntime(f.root)
    assert.ok(await f.exists(db + '/dist/duckdb-eh.wasm'))
  }
})

test('the icon library test path contains runtime Unicode parsers, not development fixtures', async t => {
  const f = await fixture(t)
  const source = dirname(createRequire(createRequire(createRequire(import.meta.url).resolve('dsh-better-sidebar/package.json')).resolve('mermaid')).resolve('@iconify/utils'))
  await f.pkg('@iconify/utils', '3.1.4')
  await f.put('@iconify/utils/lib/index.js', await readFile(join(source, 'index.js')))
  await f.put('@iconify/utils/lib/emoji/test/example.js')
  await afterPack.prunePackagedRuntime(f.root)
  assert.equal(await f.exists('@iconify/utils/lib/emoji/test/example.js'), false)
  assert.ok(await f.exists('@iconify/utils/lib/emoji/test/parse.js'))
  assert.equal(afterPack.classifyPrunableFile('@iconify/utils/lib/emoji/test/parse.js'), undefined)
})

test('only standalone distributions are removed for known Node consumers, never workers or font data', async t => {
  const f = await fixture(t)
  await f.pkg('@ningbainb/dsh-utility-kit', '0.1.0', { '@zip.js/zip.js': '2.25.1' })
  await f.pkg('@ningbainb/dsh-doc-ingest', '0.1.0', { '@cantoo/pdf-lib': '2.11.1', '@pdf-lib/fontkit': '1.1.1' })
  await f.pkg('@ningbainb/dsh-im-hub', '0.1.0', { '@larksuiteoapi/node-sdk': '1.77.0' })
  await f.put('@larksuiteoapi/node-sdk/package.json', JSON.stringify({ name: '@larksuiteoapi/node-sdk', version: '1.77.0', main: './lib/index.js' }))
  await f.pkg('@zip.js/zip.js', '2.25.1')
  await f.pkg('@cantoo/pdf-lib', '2.11.1')
  await f.pkg('@pdf-lib/fontkit', '1.1.1')
  const keep = ['@larksuiteoapi/node-sdk/lib/index.js', '@cantoo/pdf-lib/cjs/index.js', '@cantoo/pdf-lib/es/index.js',
    '@cantoo/pdf-lib/dist/standard-fonts/font.js', '@pdf-lib/fontkit/dist/fontkit.es.js', '@pdf-lib/fontkit/dist/fontkit.umd.js',
    '@zip.js/zip.js/index.js', '@zip.js/zip.js/index.cjs', '@zip.js/zip.js/dist/zip-module.wasm',
    '@zip.js/zip.js/dist/zip-web-worker.js', '@zip.js/zip.js/dist/zip-web-worker-native.js', '@zip.js/zip.js/dist/new.js']
  const omit = ['@larksuiteoapi/node-sdk/es/index.js', '@cantoo/pdf-lib/dist/pdf-lib.esm.js',
    '@pdf-lib/fontkit/dist/fontkit.umd.min.js', '@zip.js/zip.js/dist/zip-fs-core-external.min.js']
  for (const path of [...keep, ...omit]) await f.put(path)
  const report = await afterPack.prunePackagedRuntime(f.root)
  assert.equal(report.categories['unused-distribution-bundle'], omit.length)
  for (const path of keep) assert.ok(await f.exists(path), path)
  for (const path of omit) assert.equal(await f.exists(path), false, path)
})
