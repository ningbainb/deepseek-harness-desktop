import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import test from 'node:test'
import { dismissStartupContinuationDialogs } from '../scripts/dismiss-onboarding-fixture.mjs'
import { selectShardSuites } from '../scripts/regression-e2e-shards.mjs'
import { selectSkinRegression, skinRegressionSuiteArgs } from '../scripts/skin-regression-fixture.mjs'

test('regression suites classify their result only after their output pipes close', async () => {
  const source = await readFile(new URL('../scripts/run-regression-e2e.mjs', import.meta.url), 'utf8')
  assert.match(source, /child\.on\('close', \(code, signal\) =>/u)
  assert.doesNotMatch(source, /child\.on\('exit',/u)
})

test('startup continuation can settle before the deferred Star surface is mounted', async () => {
  let starChecks = 0
  let dialogChecks = 0
  await dismissStartupContinuationDialogs({
    async waitForTimeout() {},
    locator() {
      return {
        async isVisible() { starChecks += 1; return false },
      }
    },
    getByRole() {
      return {
        filter() {
          return { async isVisible() { dialogChecks += 1; return false } }
        },
      }
    },
  })
  assert.equal(starChecks, 8)
  assert.equal(dialogChecks, 8)
})

test('CORE regression retains the real background-residency lifecycle verifier', async () => {
  const source = await readFile(new URL('../scripts/run-regression-e2e.mjs', import.meta.url), 'utf8')
  const core = source.slice(source.indexOf('const CORE_SUITES = ['), source.indexOf('const PACKAGED_SUITES = ['))
  assert.match(core, /script: 'scripts\/verify-background-residency.mjs'/u)
  const verifier = await readFile(new URL('../scripts/verify-background-residency.mjs', import.meta.url), 'utf8')
  assert.match(verifier, /await verifyHiddenRuntime\(optedIn\)/u)
  assert.match(verifier, /await quitFromTray\(\)/u)
  assert.match(verifier, /ownedProcessesStopped\(owned\)/u)
  assert.match(verifier, /'explicit quit reaps the owned process tree', 90_000/u)
  assert.match(verifier, /applicationChild = application\.process\(\)/u)
  assert.match(verifier, /ownedProcessIds\(applicationChild\.pid\)/u)
  assert.match(verifier, /closeIsolatedElectron\(application, \{ child: applicationChild \}\)/u)
})

test('Windows source core runs the SSH, Composer/companion and LAN gateway fixtures once using source mode', async () => {
  const runner = await readFile(new URL('../scripts/run-regression-e2e.mjs', import.meta.url), 'utf8')
  const start = runner.indexOf('const CORE_SUITES = [')
  const end = runner.indexOf('const PACKAGED_SUITES = [', start)
  const suites = new Function('SOURCE_ONLY', 'process', `${runner.slice(start, end)}; return CORE_SUITES`)
  const environment = { platform: 'win32', env: {} }
  for (const suffix of ['ssh', 'agent-work', 'local-lan-gateway']) {
    const script = `scripts/verify-packaged-${suffix}.mjs`
    assert.deepEqual(suites(true, environment).filter(suite => suite.script === script).map(suite => suite.args), [['--source']])
    assert.ok(suites(false, environment).every(suite => suite.script !== script))
  }
})

test('Skin Center runs once in source core and in the packaged release gate', async () => {
  const runner = await readFile(new URL('../scripts/run-regression-e2e.mjs', import.meta.url), 'utf8')
  const start = runner.indexOf('const CORE_SUITES = [')
  const end = runner.indexOf('function runSuite(', start)
  const suites = new Function('SOURCE_ONLY', 'process', `${runner.slice(start, end)}; return { CORE_SUITES, PACKAGED_SUITES }`)
  const extract = list => list.filter(suite => suite.script === 'scripts/verify-skin-center.mjs')
  const environment = { platform: 'win32', env: {} }
  const source = suites(true, environment)
  assert.equal(extract(source.CORE_SUITES).length, 1)
  assert.equal(extract(source.PACKAGED_SUITES).length, 0)
  const packaged = suites(false, environment)
  assert.equal(extract(packaged.CORE_SUITES).length, 0)
  assert.equal(extract(packaged.PACKAGED_SUITES).length, 1)
})

test('full release shards schedule each document scenario once and core retains only the scan approval case', async () => {
  const runner = await readFile(new URL('../scripts/run-regression-e2e.mjs', import.meta.url), 'utf8')
  const start = runner.indexOf('const CORE_SUITES = [')
  const end = runner.indexOf('function runSuite(', start)
  const suites = new Function('SOURCE_ONLY', 'process', `${runner.slice(start, end)}; return { CORE_SUITES, PACKAGED_SUITES }`)
  const documentSuites = list => list.filter(suite => suite.script === 'scripts/verify-scanned-pdf.mjs')
  for (const source of [true, false]) {
    const { CORE_SUITES, PACKAGED_SUITES } = suites(source, { platform: 'win32', env: {} })
    assert.deepEqual(documentSuites(CORE_SUITES).map(suite => suite.args), [[]])
    const all = [...CORE_SUITES, ...PACKAGED_SUITES]
    const total = 8
    const shards = Array.from({ length: total }, (_, index) => selectShardSuites(all, { index: index + 1, total }))
    assert.equal(shards.flat().length, all.length)
    assert.equal(new Set(shards.flat()).size, all.length)
    const slowScripts = ['scripts/verify-conversation-scroll.mjs', 'scripts/verify-packaged-agent-work.mjs']
    const slowShards = slowScripts.map(script => shards.findIndex(shard => shard.some(suite => suite.script === script && suite.args.length === 0)))
    assert.ok(slowShards.every(index => index >= 0))
    assert.notEqual(slowShards[0], slowShards[1], 'keep both long-form scenarios on separate runners')
    const scheduled = documentSuites(shards.flat())
    assert.deepEqual(scheduled.map(suite => suite.args.join(' ')).sort(), ['', '--pdf-attachment-only', '--workbook-read-only'])
    assert.equal(new Set(scheduled.map(suite => suite.name)).size, 3)
  }
})

for (const completedAt of [89_999, 90_000, 90_001]) {
  test(`background quit inventory completing at ${completedAt}ms obeys the unchanged 90s deadline`, async () => {
    const source = await readFile(new URL('../scripts/verify-background-residency.mjs', import.meta.url), 'utf8')
    const start = source.indexOf('async function waitUntil(')
    const end = source.indexOf('\nasync function menuAction(', start)
    assert.ok(start >= 0 && end > start)
    let now = 0
    const waitUntil = new Function('Date', 'delay', `${source.slice(start, end)}; return waitUntil`)(
      { now: () => now }, async () => { now += 100 },
    )
    const operation = waitUntil(async () => { now = completedAt; return true }, 'owned process inventory', 90_000)
    if (completedAt < 90_000) await operation
    else await assert.rejects(operation, /background residency timed out: owned process inventory/u)
  })
}

test('complete release regression includes the real original plugin configuration form and save', async () => {
  const source = await readFile(new URL('../scripts/run-regression-e2e.mjs', import.meta.url), 'utf8')
  const packagedSuites = source.slice(source.indexOf('const PACKAGED_SUITES = ['), source.indexOf('function runSuite('))
  assert.match(packagedSuites, /script: 'scripts\/verify-plugin-options.mjs'/u)
  const verifier = await readFile(new URL('../scripts/verify-plugin-options.mjs', import.meta.url), 'utf8')
  assert.match(verifier, /preparePluginOptionsArchive\(/u)
  assert.match(verifier, /\[data-configure-plugin="dsh-free-search"\]/u)
  assert.match(verifier, /await pluginPage\.locator\('button\.dshfs-save'\)\.click\(\)/u)
  assert.match(verifier, /assert\.match\(patch, \/ddg-lite\/u\)/u)
  assert.doesNotMatch(verifier, /force: true/u)
})

async function regressionFixture({ collectFailures, acceptedIssues = [], errorWithoutResult = false, successfulOnly = false, packaged = false, preparationFails = false, originFails = false }) {
  const source = await readFile(new URL('../scripts/run-regression-e2e.mjs', import.meta.url), 'utf8')
  const start = source.indexOf('async function main() {')
  const end = source.indexOf('main().catch(', start)
  assert.ok(start >= 0 && end > start)
  const suites = ['failed-first', 'passed-middle', 'failed-last'].map(name => ({ name }))
  const executed = []
  const receipts = []
  const output = []
  const processFixture = { env: packaged ? { DSH_DESKTOP_E2E_EXECUTABLE: 'fixture-packaged.exe' } : {}, exit: code => { throw new Error(`exit ${code}`) }, exitCode: 0 }
  const preparations = []
  const verifyWorkspaceOrigins = () => {
    preparations.push('workspace-origins')
    if (originFails) throw new Error('foreign workspace dependency')
  }
  const prepareSourceSkins = async () => {
    assert.deepEqual(executed, [], 'source preparation must finish before any suite launches')
    preparations.push('source-skins')
    if (preparationFails) throw new Error('source skin preparation failed')
    return ['fixture-skin']
  }
  const runSuite = async suite => {
    executed.push(suite.name)
    const status = !successfulOnly && suite.name.startsWith('failed') ? 'failed' : 'passed'
    const result = { name: suite.name, status }
    if (status === 'failed') throw Object.assign(new Error(suite.name), errorWithoutResult ? {} : { suiteResult: result })
    return result
  }
  const main = new Function('IS_FULL', 'CORE_SUITES', 'PACKAGED_SUITES', 'COLLECT_FAILURES', 'runSuite', 'writeReceipt', 'acceptedIssues', 'process', 'console', 'setTimeout', 'prepareSourceSkins', 'verifyWorkspaceOrigins', 'SKIN_REGRESSION', 'skinRegressionSuiteArgs', `${source.slice(start, end)}; return main`)(
    true, suites.slice(0, 2), suites.slice(2), collectFailures, runSuite,
    receipt => receipts.push(structuredClone(receipt)), acceptedIssues, processFixture,
    { log: message => output.push(message), error: message => output.push(message) }, callback => callback(), prepareSourceSkins, verifyWorkspaceOrigins,
    selectSkinRegression(['--full']), skinRegressionSuiteArgs,
  )
  return { main, executed, receipts, output, processFixture, preparations }
}

test('source preparation completes once before regression while packaged assets remain untouched', async () => {
  const source = await regressionFixture({ collectFailures: true, successfulOnly: true })
  await source.main()
  assert.deepEqual(source.preparations, ['workspace-origins', 'source-skins'])
  assert.equal(source.executed.length, 3)
  const packaged = await regressionFixture({ collectFailures: true, successfulOnly: true, packaged: true })
  await packaged.main()
  assert.deepEqual(packaged.preparations, [])
  assert.equal(packaged.executed.length, 3)
})

test('a foreign workspace dependency blocks source preparation and launch', async () => {
  const fixture = await regressionFixture({ collectFailures: true, originFails: true })
  await assert.rejects(fixture.main(), /foreign workspace dependency/u)
  assert.deepEqual(fixture.preparations, ['workspace-origins'])
  assert.deepEqual(fixture.executed, [])
  assert.deepEqual(fixture.receipts, [])
})

test('failed source preparation blocks every suite without a passing checkpoint', async () => {
  const fixture = await regressionFixture({ collectFailures: true, preparationFails: true })
  await assert.rejects(fixture.main(), /source skin preparation failed/u)
  assert.deepEqual(fixture.executed, [])
  assert.deepEqual(fixture.receipts, [])
  assert.ok(fixture.output.every(message => !message.includes('[ALL PASSED]')))
})

test('the default regression gate still fails fast without authorizing later suites', async () => {
  const fixture = await regressionFixture({ collectFailures: false })
  await assert.rejects(fixture.main(), /exit 1/u)
  assert.deepEqual(fixture.executed, ['failed-first'])
  assert.equal(fixture.receipts.at(-1).status, 'failed')
  assert.deepEqual(fixture.receipts.at(-1).suites, [{ name: 'failed-first', status: 'failed' }])
})

test('failure collection executes every suite and retains all failures with a failing exit code', async () => {
  const fixture = await regressionFixture({ collectFailures: true, acceptedIssues: ['unrelated-known-issue'] })
  await fixture.main()
  assert.deepEqual(fixture.executed, ['failed-first', 'passed-middle', 'failed-last'])
  assert.equal(fixture.processFixture.exitCode, 1)
  const receipt = fixture.receipts.at(-1)
  assert.equal(receipt.status, 'failed')
  assert.deepEqual(receipt.suites.map(suite => suite.status), ['failed', 'passed', 'failed'])
  assert.equal(receipt.failure, 'failed-first\nfailed-last')
  assert.ok(fixture.output.some(message => message.includes('[FAILED]')))
  assert.ok(fixture.output.every(message => !message.includes('[ALL PASSED]')))
  const checkpoint = fixture.receipts.find(receipt => receipt.suites.length === 2)
  assert.equal(checkpoint.status, 'failed')
  assert.equal(checkpoint.terminal, false)
  assert.equal(checkpoint.failure, 'failed-first')
})

test('successful checkpoints remain non-terminal until every requested suite finishes', async () => {
  const fixture = await regressionFixture({ collectFailures: true, successfulOnly: true })
  await fixture.main()
  assert.deepEqual(fixture.executed, ['failed-first', 'passed-middle', 'failed-last'])
  const checkpoints = fixture.receipts.filter(receipt => receipt.terminal === false)
  assert.deepEqual(checkpoints.map(receipt => receipt.suites.length), [1, 2, 3])
  assert.deepEqual(checkpoints.map(receipt => receipt.status), ['running', 'running', 'running'])
  assert.equal(fixture.receipts.at(-1).status, 'passed')
  assert.equal(fixture.processFixture.exitCode, 0)
})

test('disk checkpoints cannot claim completion or finishedAt until all suites finish', async testContext => {
  const home = await mkdtemp(join(tmpdir(), 'desktop-regression-receipt-'))
  testContext.after(() => rm(home, { recursive: true, force: true }))
  const receiptPath = join(home, 'evidence', 'receipt.json')
  const source = await readFile(new URL('../scripts/run-regression-e2e.mjs', import.meta.url), 'utf8')
  const start = source.indexOf('function writeReceipt(')
  const end = source.indexOf('async function main()', start)
  assert.ok(start >= 0 && end > start)
  const writer = new Function('RECEIPT_PATH', 'APP_DIR', 'VERSION', 'IS_FULL', 'SOURCE_ONLY', 'CORE_SUITES', 'PACKAGED_SUITES', 'acceptedIssues', 'repositoryCommit', 'releaseArtifactEvidence', 'process', 'relative', 'resolve', 'dirname', 'mkdirSync', 'writeFileSync', 'renameSync', 'rmSync', 'console', 'SKIN_REGRESSION', `${source.slice(start, end)}; return writeReceipt`)(
    receiptPath, home, '4.4.1', true, false, [{}, {}], [{}], [],
    () => 'fixture-commit', () => undefined, { env: {}, pid: process.pid },
    relative, resolve, dirname, mkdirSync, writeFileSync, renameSync, rmSync, { log() {} }, selectSkinRegression(['--full']),
  )
  const startedAt = Date.now()
  writer({ startedAt, finishedAt: startedAt + 1000, status: 'running', suites: [{ status: 'passed' }], terminal: false })
  const running = JSON.parse(await readFile(receiptPath, 'utf8'))
  assert.equal(running.status, 'running')
  assert.equal(running.completedSuites, 1)
  assert.equal(running.totalSuites, 3)
  assert.equal(running.completed, false)
  assert.equal(running.skinMatrix, 'full')
  assert.equal(Object.hasOwn(running, 'finishedAt'), false)
  assert.equal(running.updatedAt, new Date(startedAt + 1000).toISOString())
  const suites = [{ status: 'passed' }, { status: 'failed' }, { status: 'passed' }]
  writer({ startedAt, finishedAt: startedAt + 2000, status: 'failed', suites, terminal: false, failure: 'fixture-failure' })
  const interrupted = JSON.parse(await readFile(receiptPath, 'utf8'))
  assert.equal(interrupted.status, 'failed')
  assert.equal(interrupted.completedSuites, 3)
  assert.equal(interrupted.completed, false)
  assert.equal(interrupted.failure, 'fixture-failure')
  assert.equal(Object.hasOwn(interrupted, 'finishedAt'), false)
  writer({ startedAt, finishedAt: startedAt + 3000, status: 'failed', suites, failure: 'fixture-failure' })
  const finished = JSON.parse(await readFile(receiptPath, 'utf8'))
  assert.equal(finished.completed, true)
  assert.equal(finished.status, 'failed')
  assert.equal(finished.finishedAt, new Date(startedAt + 3000).toISOString())
  assert.deepEqual(finished.suites, suites)
  assert.deepEqual(finished.acceptedIssues, [])
})

test('failure collection records failed suites even when launch rejects without a child result', async () => {
  const fixture = await regressionFixture({ collectFailures: true, errorWithoutResult: true })
  await fixture.main()
  assert.equal(fixture.processFixture.exitCode, 1)
  const receipt = fixture.receipts.at(-1)
  assert.equal(receipt.status, 'failed')
  assert.deepEqual(receipt.suites.map(suite => suite.name), ['failed-first', 'passed-middle', 'failed-last'])
  assert.deepEqual(receipt.suites.map(suite => suite.status), ['failed', 'passed', 'failed'])
  assert.equal(receipt.suites[0].reason, 'failed-first')
  assert.equal(receipt.suites[2].reason, 'failed-last')
})

test('suite exit can precede inherited output and must not authorize the next suite', { timeout: 10000 }, async () => {
  const source = await readFile(new URL('../scripts/run-regression-e2e.mjs', import.meta.url), 'utf8')
  const start = source.indexOf('function runSuite(suite) {')
  const end = source.indexOf('function repositoryCommit()', start)
  assert.ok(start >= 0 && end > start)
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() })
  let output = ''
  const processFixture = {
    execPath: 'fixture-node', env: {},
    stdout: { write: chunk => { output += chunk.toString() } },
    stderr: { write: chunk => { output += chunk.toString() } },
  }
  const runSuite = new Function('spawn', 'process', 'APP_DIR', 'console', `${source.slice(start, end)}; return runSuite`)(
    () => child, processFixture, 'fixture-app', { log() {} },
  )
  let settled = false
  const result = runSuite({ name: 'Fixture suite', script: 'fixture.mjs', args: [] })
  result.then(() => { settled = true })
  const closed = once(child, 'close')
  const exited = once(child, 'exit')
  child.emit('exit', 0, null)
  const [exitCode, exitSignal] = await exited
  assert.equal(exitCode, 0)
  assert.equal(exitSignal, null)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false, 'the next suite must not start while output pipes remain open')
  assert.doesNotMatch(output, /suite-output-drained/u)
  child.stdout.emit('data', Buffer.from('suite-output-drained'))
  child.emit('close', 0, null)
  const [closeCode, closeSignal] = await closed
  assert.equal(closeCode, 0)
  assert.equal(closeSignal, null)
  assert.equal((await result).status, 'passed')
  assert.equal(settled, true)
  assert.match(output, /suite-output-drained/u)
})
