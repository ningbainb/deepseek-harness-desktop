import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { gzipSync } from 'node:zlib'
import { compareEvolutionWorkloads } from './compare-evolution-workloads.mjs'
import { chatPackage, csvName, fastPackage, observeTables, officeProvenance, produceWorkbook, recalculate,
  recalculatedName } from './evolution-spreadsheet-runtime.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const script = fileURLToPath(import.meta.url)
const exec = promisify(execFile)
const env = { ...process.env, GIT_NO_LAZY_FETCH: '1' }
delete env.NODE_OPTIONS
delete env.NODE_PATH
const invoke = (program, args) => exec(program, args, { cwd: repo, env, encoding: 'buffer', windowsHide: true,
  timeout: 150_000, maxBuffer: 16 * 1024 * 1024 })
const git = async (...args) => (await invoke('git', ['--no-optional-locks', '--no-replace-objects', ...args])).stdout
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const json = value => JSON.stringify(value, null, 2) + '\n'
const readJson = async path => JSON.parse(await readFile(path, 'utf8'))
const write = (path, bytes) => writeFile(path, bytes, { flag: 'wx' })
const id = 'evolution-spreadsheet-product-chain-v1'
const repetitions = 3
const metrics = ['workflowMs', 'renderedBytes']
const variants = ['stable', 'current']
const stable = '4d22449f594d823d652aa1256c53c86d114c63a2'
const checker = 'scripts/verify-evolution-spreadsheets.py'
const methods = ['scripts/benchmark-evolution-spreadsheets.mjs', 'scripts/evolution-spreadsheet-runtime.mjs', checker,
  'scripts/compare-evolution-workloads.mjs']
const workbookName = '合成账簿 Phase 7.xlsx'
const csvRows = 12_003
const workbookRows = 512
const requests = {
  csvRead: { path: csvName, offset: 0, limit: 200, columns: ['编号', '区域', '金额', '备注'] },
  csvTail: { path: csvName, offset: csvRows - 3, limit: 3, columns: ['备注', '编号'] },
  csvAnalysis: { path: csvName, columns: ['金额'], groupBy: '区域', head: 4 },
  xlsxAnalysis: { columns: ['单价', '数量', '金额', '总额'], groupBy: '区域', head: 4 },
}
const regions = ['宁波,东部', '台中', '𠀀海岸']
const memos = ['=SUM(1,2)', '+文字', '-文字', '@备注', '第一行\r\n带"引号"且有逗号,𠀀']

function inputs() {
  const rowCsv = cells => cells.map(cell => `"${cell.replaceAll('"', '""')}"`).join(',') + '\r\n'
  const csv = Buffer.from('\uFEFF' + rowCsv(requests.csvRead.columns) + Array.from({ length: csvRows }, (_, index) => {
    const amount = index % 17 === 0 ? '' : index % 29 === 0 ? '待录' : String(index % 1001 - 500)
    const memo = index < memos.length ? memos[index] : `订单 ${index} 𠀀 ${'核对字段 '.repeat(22)}`
    return rowCsv([`票-${index + 1}`, regions[index % regions.length], amount, memo])
  }).join(''))
  const headers = ['区域', '单价', '数量', '金额', '备注', '审批', '标记', '总额']
  const rows = [headers.map(text => ({ text })), ...Array.from({ length: workbookRows }, (_, i) => {
    const row = i + 2
    return [{ text: regions[i % regions.length] }, { number: i % 23 + 3 }, { number: i % 9 + 1 }, { formula: `=B${row}*C${row}` },
      { text: i < memos.length ? memos[i] : `货品 𠀀 ${i + 1}` }, { text: '已确认' }, { boolean: i % 2 === 0 },
      i === 0 ? { formula: `=SUM(D2:D${workbookRows + 1})` } : {}]
  })]
  const draft = Buffer.from(json({ title: workbookName.slice(0, -5), rows,
    validations: [{ range: `F2:F${workbookRows + 1}`, choices: ['已确认', ' 待核对', '_x000A_'] }] }))
  return { csv, draft }
}

const chatParts = ['client/office-export.js', 'client/ooxml-package.js', 'core/office-drafts.js',
  'core/spreadsheet-formula.js', 'host/office-tools.js', 'invariant.js']
const dependencyNames = {
  [chatPackage]: ['@deepseek-ai/dsh-tools', 'fflate'],
  [fastPackage]: ['@duckdb/duckdb-wasm', 'apache-arrow', 'ignore', 'saxes', 'yauzl'],
}
const utilitySource = 'packages/dsh-utility-kit/src/index.ts'
const sourceRoot = (output, role) => join(output, 'sources', role)
const sampleRoot = (output, role, repetition) => join(output, 'samples', `${role}-${repetition}`)

async function sourcePaths(commit) {
  const files = (await git('ls-tree', '-r', '--name-only', commit, '--', `${fastPackage}/lib`)).toString().split('\n')
    .filter(path => /^packages\/nbfast\/lib\/(?:index|delimited-rows-[\w-]+|table-analysis-[\w-]+)\.js$/u.test(path))
  assert.ok(files.includes(`${fastPackage}/lib/index.js`) && files.includes(`${fastPackage}/lib/table-analysis-worker.js`))
  return [utilitySource, `${chatPackage}/package.json`, ...chatParts.map(path => `${chatPackage}/lib/types/${path}`),
    `${fastPackage}/package.json`, ...files]
}

async function stage(output, role, commit, dependencyRoot) {
  const root = sourceRoot(output, role)
  const files = []
  for (const path of await sourcePaths(commit)) {
    const bytes = await git('show', `${commit}:${path}`)
    const target = join(root, path)
    await mkdir(dirname(target), { recursive: true })
    await write(target, bytes)
    files.push({ path, sha256: digest(bytes) })
  }
  const dependencies = []
  for (const [packagePath, names] of Object.entries(dependencyNames)) {
    const installed = join(dependencyRoot, packagePath, 'node_modules')
    const pinned = await readJson(join(root, packagePath, 'package.json'))
    for (const name of names) {
      const bytes = await readFile(join(installed, name, 'package.json'))
      const metadata = JSON.parse(bytes)
      assert.equal(metadata.name, name)
      assert.equal(metadata.version, pinned.dependencies?.[name] ?? pinned.peerDependencies?.[name])
      dependencies.push({ packagePath, name, version: metadata.version, manifestSha256: digest(bytes) })
    }
    await symlink(installed, join(root, packagePath, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  }
  return { commit, files, dependencies }
}

async function methodDigests() {
  return Promise.all(methods.map(async path => ({ path, sha256: digest((await readFile(join(repo, path), 'utf8')).replaceAll('\r\n', '\n')) })))
}

async function verifySources(output, manifest) {
  assert.equal(manifest.sources.stable.commit, stable)
  for (const role of variants) {
    const { commit, files } = manifest.sources[role]
    assert.match(commit, /^[a-f0-9]{40}$/u)
    assert.deepEqual(files.map(file => file.path), await sourcePaths(commit))
    for (const { path, sha256 } of files) {
      const archived = await readFile(join(sourceRoot(output, role), path))
      assert.equal(digest(archived), sha256)
      assert.ok(archived.equals(await git('show', `${commit}:${path}`)), `Archived source differs from Git: ${path}`)
    }
  }
  assert.deepEqual(manifest.sources.current.dependencies, manifest.sources.stable.dependencies)
}

async function sample(output, role, repetition, dependencyRoot) {
  const root = sampleRoot(output, role, repetition)
  const manifest = await readJson(join(output, 'manifest.json'))
  const sources = sourceRoot(output, role)
  const sourceHashes = await Promise.all(manifest.sources[role].files.map(async ({ path }) => digest(await readFile(join(sources, path)))))
  const csv = await readFile(join(output, 'inputs', csvName))
  const draft = await readJson(join(output, 'inputs', 'workbook.json'))
  await mkdir(root)
  await write(join(root, csvName), csv)
  const started = performance.now()
  const { bytes: exported, observation: xlsx } = await produceWorkbook(sources, draft)
  assert.equal(xlsx.filename, workbookName)
  await write(join(root, xlsx.filename), exported)
  const calculated = await recalculate(dependencyRoot, root, xlsx.filename, exported)
  await write(join(root, recalculatedName), calculated.bytes)
  const nbfast = await observeTables(sources, root, xlsx.filename, requests)
  const workflowMs = performance.now() - started
  const files = []
  for (const [name, before] of [[csvName, csv], [xlsx.filename, exported], [recalculatedName, calculated.bytes]]) {
    const current = await readFile(join(root, name))
    files.push({ name, bytes: current.length, beforeSha256: digest(before), afterSha256: digest(current) })
  }
  const result = { role, repetition, pid: process.pid, sourceHashes, inputSha256: manifest.cases[0].inputSha256,
    files, xlsx, nbfast, office: { backend: calculated.backend, elapsedMs: calculated.elapsedMs }, workflowMs }
  await write(join(root, 'observation.json.gz'), gzipSync(json(result)))
}

function frozenInputs({ csv, draft }) {
  const descriptors = [csv, draft].map(bytes => ({ sha256: digest(bytes), bytes: bytes.length }))
  return { id, repetitions, inputSha256: digest(JSON.stringify({ descriptors, requests })), descriptors, requests }
}

async function audit(output) {
  const manifestText = await readFile(join(output, 'manifest.json'), 'utf8')
  const manifest = JSON.parse(manifestText)
  const input = inputs()
  assert.equal(manifest.id, id)
  assert.deepEqual(manifest.methods, await methodDigests())
  assert.deepEqual(manifest.cases, [frozenInputs(input)])
  assert.ok(input.csv.equals(await readFile(join(output, 'inputs', csvName))))
  assert.ok(input.draft.equals(await readFile(join(output, 'inputs', 'workbook.json'))))
  assert.deepEqual(manifest.metrics, metrics)
  await verifySources(output, manifest)
  const verified = JSON.parse((await invoke('python', [join(repo, checker), output])).stdout)
  const evidence = { schemaVersion: 1, manifestSha256: digest(manifestText), baseline: 'stable',
    workload: id, modelCalls: 0, providerMeasurements: null, scope: 'product-tool-export-native-recalculation-nbfast-headless',
    variants: variants.map((role, index) => {
      assert.equal(verified[index]?.id, role)
      assert.equal(verified[index].samples.length, repetitions)
      return { id: role, samples: verified[index].samples.map(({ semantic, ...sample }) => ({
        ...sample, caseId: id, inputSha256: manifest.cases[0].inputSha256, sourceSha256: digest(JSON.stringify(semantic)), semantic,
      })) }
    }),
  }
  const comparison = compareEvolutionWorkloads(manifestText, evidence)
  return { evidence, comparison }
}

async function run(output, dependencyRoot, revision) {
  const commit = (await git('rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`)).toString().trim()
  await mkdir(output)
  await mkdir(join(output, 'samples'))
  await mkdir(join(output, 'inputs'))
  const fixture = inputs()
  await write(join(output, 'inputs', csvName), fixture.csv)
  await write(join(output, 'inputs', 'workbook.json'), fixture.draft)
  const sources = { stable: await stage(output, 'stable', stable, dependencyRoot), current: await stage(output, 'current', commit, dependencyRoot) }
  const order = Array.from({ length: repetitions }, (_, i) => i % 2 ? [...variants].reverse() : variants)
  const office = await officeProvenance(dependencyRoot)
  const manifest = { schemaVersion: 1, id, cases: [frozenInputs(fixture)], metrics, methods: await methodDigests(), sources, order,
    office, node: process.version, platform: process.platform, arch: process.arch }
  await write(join(output, 'manifest.json'), json(manifest))
  for (const [repetition, positions] of order.entries()) {
    for (const role of positions) {
      await invoke(process.execPath, [script, 'sample', output, role, String(repetition), dependencyRoot])
      console.log(`Recorded ${role} sample ${repetition + 1}/${repetitions}`)
    }
  }
  const receipt = await audit(output)
  await write(join(output, 'receipt.json'), json(receipt))
  console.log(json(receipt.comparison))
  assert.ok(receipt.comparison.variants.every(variant => variant.eligible))
}

const [mode, outputArg, ...args] = process.argv.slice(2)
assert.ok(outputArg && ['run', 'verify', 'sample'].includes(mode),
  'Usage: node scripts/benchmark-evolution-spreadsheets.mjs run <new-output> <installed-dependencies-worktree> <current-Git-revision> | verify <output>')
const output = resolve(outputArg)
if (mode === 'sample') {
  const [role, number, root] = args
  const repetition = Number(number)
  assert.ok(args.length === 3 && variants.includes(role) && Number.isSafeInteger(repetition) && repetition >= 0 && repetition < repetitions)
  await sample(output, role, repetition, resolve(root))
} else if (mode === 'run') {
  assert.equal(args.length, 2)
  await run(output, resolve(args[0]), args[1])
} else {
  assert.equal(args.length, 0)
  const receipt = await audit(output)
  assert.deepEqual(receipt, await readJson(join(output, 'receipt.json')), 'Receipt differs from the underlying workbook and tool data')
  console.log(json(receipt.comparison))
  assert.ok(receipt.comparison.variants.every(variant => variant.eligible))
}
