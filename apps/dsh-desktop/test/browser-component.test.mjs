import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { mkdtemp, readFile, writeFile, rm, readdir, readlink, stat, mkdir, realpath } from 'node:fs/promises'
import { join, isAbsolute } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { execFile } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { zipSync, Zip, ZipPassThrough } from 'fflate'

// Removing archive integrity, atomic activation or the provider's prepare barrier
// must break these tests; all downloads use real Response bodies and real files.
const modulePath = new URL('../src/browser-component.mjs', import.meta.url)
async function fixture(t, options = {}) {
  const { createBrowserComponentManager } = await import(modulePath)
  const root = await mkdtemp(join(tmpdir(), 'dsh-browser-component-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const bytes = Buffer.from(zipSync(options.files ?? { 'electron.exe': Buffer.from('electron fixture'), version: Buffer.from('44.7.0'), 'resources/default_app.asar': Buffer.from('app') }))
  const artifact = { platform: 'win32', arch: 'x64', version: '44.7.0', url: 'https://github.com/electron/electron/releases/download/v44.7.0/test.zip', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), executable: 'electron.exe', required: ['electron.exe', 'version', 'resources/default_app.asar'], ...options.artifact }
  let downloads = 0
  const manager = createBrowserComponentManager({ componentRoot: join(root, 'components'), cacheRoot: join(root, 'cache'), manifest: { schemaVersion: 1, artifacts: [artifact] }, platform: 'win32', arch: 'x64', fetch: async (...args) => { downloads++; return options.fetch ? options.fetch(bytes, ...args) : new Response(bytes) } })
  return { root, bytes, artifact, manager, downloads: () => downloads, createBrowserComponentManager }
}

test('component module exposes persistent preparation API', async () => {
  const module = await import(modulePath).catch(() => ({}))
  assert.equal(typeof module.createBrowserComponentManager, 'function')
})
test('concurrent preparation downloads once and activated complete component survives cache cleanup offline', async t => {
  const f = await fixture(t)
  const progress = []
  const [a, b] = await Promise.all([f.manager.prepare({ onProgress: state => progress.push(state) }), f.manager.prepare()])
  assert.equal(a.executablePath, b.executablePath)
  assert.equal(f.downloads(), 1)
  assert.equal(await readFile(a.executablePath, 'utf8'), 'electron fixture')
  assert.equal(f.manager.status().phase, 'ready')
  assert.ok(progress.some(state => state.receivedBytes === f.bytes.length && state.totalBytes === f.bytes.length))
  await rm(join(f.root, 'cache'), { recursive: true, force: true })
  const offline = f.createBrowserComponentManager({ componentRoot: join(f.root, 'components'), cacheRoot: join(f.root, 'cache'), manifest: { schemaVersion: 1, artifacts: [f.artifact] }, platform: 'win32', arch: 'x64', fetch: () => { throw Error('offline') } })
  assert.equal((await offline.prepare()).executablePath, a.executablePath)
})
test('preparation requested from a progress callback joins the operation already reporting progress', async t => {
  const f = await fixture(t)
  let joined
  let starts = 0
  const joinedPhases = []
  const ready = await f.manager.prepare({ onProgress: status => {
    if (status.phase === 'checking' && ++starts === 1) {
      joined = f.manager.prepare({ onProgress: current => joinedPhases.push(current.phase) })
    }
  } })
  assert.deepEqual(await joined, ready)
  assert.equal(starts, 1)
  assert.equal(joinedPhases.filter(phase => phase === 'checking').length, 1)
  assert.equal(f.downloads(), 1)
})
const mirrorUrl = 'https://registry.npmmirror.com/-/binary/electron/v44.7.0/test.zip'

test('checksum mismatch never activates or changes sources and explicit retry succeeds', async t => {
  let corrupt = true
  const f = await fixture(t, { artifact: { mirrorUrl }, fetch: bytes => new Response(corrupt ? Buffer.alloc(bytes.length) : bytes) })
  await assert.rejects(f.manager.prepare(), /SHA256/)
  assert.equal(f.manager.status().phase, 'error')
  assert.equal(f.downloads(), 1)
  corrupt = false
  await f.manager.prepare()
  assert.equal(f.downloads(), 2)
})
test('failure to fetch GitHub tries the pinned mirror and activates verified bytes', async t => {
  const urls = []
  const f = await fixture(t, { artifact: { mirrorUrl }, fetch: (bytes, url) => {
    urls.push(url)
    if (url !== mirrorUrl) throw Error('fetch failed')
    return new Response(bytes)
  } })
  const result = await f.manager.prepare()
  assert.deepEqual(urls, [f.artifact.url, mirrorUrl])
  assert.equal(await readFile(result.executablePath, 'utf8'), 'electron fixture')
  assert.deepEqual(await readdir(join(f.root, 'cache')), [])
})
test('a broken primary response is discarded before fetching the mirror', async t => {
  const f = await fixture(t, { artifact: { mirrorUrl }, fetch: (bytes, url) => new Response(url === mirrorUrl ? bytes : bytes.subarray(0, 7)) })
  await f.manager.prepare()
  assert.equal(f.downloads(), 2)
  assert.equal(f.manager.status().phase, 'ready')
})

test('the mirror starts while cancellation of the failed primary response is pending', async t => {
  const cleanup = Promise.withResolvers()
  const deadline = new AbortController()
  let discarded = false
  const f = await fixture(t, {
    artifact: { mirrorUrl },
    fetch: (bytes, url) => url === mirrorUrl ? new Response(bytes) : new Response(new ReadableStream({
      cancel() { discarded = true; return cleanup.promise },
    }), { status: 503 }),
  })
  const preparation = f.manager.prepare()
  try {
    const ready = await Promise.race([preparation, delay(2_000, undefined, { signal: deadline.signal })])
    assert.ok(ready)
    assert.equal(discarded, true)
    assert.equal(f.downloads(), 2)
    assert.deepEqual(await readdir(join(f.root, 'cache')), [])
  } finally {
    deadline.abort()
    cleanup.resolve()
    await preparation
  }
})

test('cancelling before headers returns promptly and discards a late browser response', async t => {
  const started = Promise.withResolvers()
  const lateResponse = Promise.withResolvers()
  const discarded = Promise.withResolvers()
  const deadline = new AbortController()
  let failure
  const f = await fixture(t, {
    artifact: { mirrorUrl },
    fetch() { started.resolve(); return lateResponse.promise },
  })
  const preparation = f.manager.prepare().catch(error => { failure = error })
  const late = new Response(new ReadableStream({ cancel() { discarded.resolve(true) } }))
  try {
    await started.promise
    f.manager.cancel()
    assert.equal(await Promise.race([preparation.then(() => true), delay(2_000, false, { signal: deadline.signal })]), true)
    assert.match(failure?.message ?? '', /cancel/i)
    assert.equal(f.downloads(), 1)
    assert.deepEqual(await readdir(join(f.root, 'cache')), [])
    lateResponse.resolve(late)
    assert.equal(await Promise.race([discarded.promise, delay(2_000, false, { signal: deadline.signal })]), true)
  } finally {
    lateResponse.resolve(new Response(null, { status: 503 }))
    deadline.abort()
    await preparation
  }
})

test('an oversized browser archive ends promptly and never tries the mirror', async t => {
  const cleanup = Promise.withResolvers()
  const deadline = new AbortController()
  let discarded = false
  let failure
  const f = await fixture(t, {
    artifact: { mirrorUrl },
    fetch: bytes => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(bytes.byteLength + 1)) },
      cancel() { discarded = true; return cleanup.promise },
    })),
  })
  const preparation = f.manager.prepare().catch(error => { failure = error })
  try {
    assert.equal(await Promise.race([preparation.then(() => true), delay(2_000, false, { signal: deadline.signal })]), true)
    assert.match(failure?.message ?? '', /archive size mismatch/u)
    assert.equal(discarded, true)
    assert.equal(f.downloads(), 1)
    assert.deepEqual(await readdir(join(f.root, 'cache')), [])
    assert.deepEqual(await readdir(join(f.root, 'components')), [])
  } finally {
    cleanup.resolve()
    deadline.abort()
    await preparation
  }
})
test('a corrupted mirror cannot activate or leave a partial component', async t => {
  const f = await fixture(t, { artifact: { mirrorUrl }, fetch: (bytes, url) =>
    url === mirrorUrl ? new Response(Buffer.alloc(bytes.length)) : new Response(null, { status: 503 }) })
  await assert.rejects(f.manager.prepare(), /SHA256 mismatch/)
  assert.deepEqual(await readdir(join(f.root, 'components')), [])
  assert.deepEqual(await readdir(join(f.root, 'cache')), [])
})
test('cancellation aborts pending download, cleans temporary files and allows retry', async t => {
  let block = true
  const f = await fixture(t, { fetch: (bytes, url, { signal }) => block ? new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }) }) : new Response(bytes) })
  const running = f.manager.prepare()
  while (f.downloads() === 0) await new Promise(resolve => setTimeout(resolve, 5))
  f.manager.cancel()
  await assert.rejects(running, /cancel|abort/i)
  assert.equal(f.manager.status().phase, 'cancelled')
  block = false
  await f.manager.prepare()
  assert.equal(f.manager.status().phase, 'ready')
})
test('deleted activated payload is detected and repaired, unsupported architecture rejected before network', async t => {
  const f = await fixture(t)
  const ready = await f.manager.prepare()
  await rm(ready.executablePath)
  await f.manager.prepare()
  assert.equal(f.downloads(), 2)
  assert.throws(() => f.createBrowserComponentManager({ componentRoot: join(f.root, 'other'), cacheRoot: join(f.root, 'cache'), platform: 'win32', arch: 'arm64', manifest: { schemaVersion: 1, artifacts: [f.artifact] } }), /unsupported/)
})
test('separate managers coordinate through filesystem lock and do not download twice', async t => {
  const f = await fixture(t)
  const second = f.createBrowserComponentManager({ componentRoot: join(f.root, 'components'), cacheRoot: join(f.root, 'cache'), manifest: { schemaVersion: 1, artifacts: [f.artifact] }, platform: 'win32', arch: 'x64', fetch: () => { throw Error('duplicate download') } })
  const first = f.manager.prepare()
  while (f.downloads() === 0) await new Promise(resolve => setTimeout(resolve, 1))
  await Promise.all([first, second.prepare()])
  assert.equal(f.downloads(), 1)
})
test('cache nested around persistent components is rejected', async t => {
  const f = await fixture(t)
  assert.throws(() => f.createBrowserComponentManager({ componentRoot: join(f.root, 'cache', 'components'), cacheRoot: join(f.root, 'cache'), manifest: { schemaVersion: 1, artifacts: [f.artifact] }, platform: 'win32', arch: 'x64' }), /separate/)
})

test('preflight can reuse an existing official ZIP with full integrity verification and no network', async t => {
  const f = await fixture(t, { fetch: () => { throw Error('network forbidden') } })
  const archivePath = join(f.root, 'official.zip')
  await writeFile(archivePath, f.bytes)
  await f.manager.prepare({ archivePath })
  assert.equal(f.downloads(), 0)
  assert.equal(await readFile(archivePath, 'utf8'), f.bytes.toString('utf8'))
  assert.deepEqual(await readdir(join(f.root, 'cache')), [])
})

test('preflight refuses to activate an archive changed after its initial integrity check', async t => {
  const files = name => ({
    'electron.exe': [Buffer.from(name), { level: 0 }],
    version: Buffer.from('44.7.0'),
    'resources/default_app.asar': Buffer.from('app'),
  })
  const f = await fixture(t, { files: files('original bytes'), fetch: () => { throw Error('network forbidden') } })
  const archivePath = join(f.root, 'official.zip')
  const replacement = Buffer.from(zipSync(files('modified bytes')))
  assert.equal(replacement.length, f.bytes.length)
  await writeFile(archivePath, f.bytes)
  await assert.rejects(f.manager.prepare({
    archivePath,
    onProgress: status => {
      if (status.phase === 'extracting') writeFileSync(archivePath, replacement)
    },
  }), /SHA256 mismatch/u)
  assert.deepEqual(await readdir(join(f.root, 'components')), [])
  assert.deepEqual(await readFile(archivePath), replacement)
})

test('ZIP extraction rejects traversal and escaping links without outside writes', async t => {
  const { extractBrowserComponentArchive } = await import(modulePath)
  const f = await fixture(t)
  const archive = join(f.root, 'hostile.zip')
  await writeFile(archive, zipSync({ '../outside.txt': Buffer.from('unsafe') }))
  await assert.rejects(extractBrowserComponentArchive(archive, join(f.root, 'stage')), /unsafe/)
  await assert.rejects(stat(join(f.root, 'outside.txt')), { code: 'ENOENT' })
  await writeFile(archive, zipSync({ 'bad-link': [Buffer.from('../../outside'), { os: 3, attrs: 0xa1ff0000 }] }))
  await assert.rejects(extractBrowserComponentArchive(archive, join(f.root, 'stage')), /unsafe/)
})

test('browser extraction streams across chunks and completes ZIP data descriptors and empty entries', async t => {
  const { extractBrowserComponentArchive } = await import(modulePath)
  const f = await fixture(t)
  const archive = join(f.root, 'streaming.zip')
  const stage = join(f.root, 'streaming')
  const payload = Buffer.alloc(700_000, 0x61)
  const chunks = []
  const zip = new Zip((error, chunk) => {
    if (error) throw error
    chunks.push(chunk)
  })
  for (const [name, bytes] of [['electron.exe', payload], ['empty.txt', new Uint8Array()]]) {
    const entry = new ZipPassThrough(name)
    zip.add(entry)
    entry.push(bytes, true)
  }
  zip.end()
  await writeFile(archive, Buffer.concat(chunks))
  const records = await extractBrowserComponentArchive(archive, stage)
  assert.deepEqual(records.map(({ path, size }) => [path, size]), [['electron.exe', payload.length], ['empty.txt', 0]])
  assert.deepEqual(await readFile(join(stage, 'electron.exe')), payload)
})

test('verified archive still must contain the complete payload and exact version', async t => {
  const incomplete = await fixture(t, { files: { 'electron.exe': Buffer.from('fixture'), version: Buffer.from('44.7.0') } })
  await assert.rejects(incomplete.manager.prepare(), /incomplete/)
  assert.equal(incomplete.manager.status().phase, 'error')
  const wrongVersion = await fixture(t, { files: { 'electron.exe': Buffer.from('fixture'), version: Buffer.from('43.0.0'), 'resources/default_app.asar': Buffer.from('app') } })
  await assert.rejects(wrongVersion.manager.prepare(), /version mismatch/)
})

test('cancelling after archive verification cannot activate a partial extracted component', async t => {
  const f = await fixture(t)
  await assert.rejects(f.manager.prepare({ onProgress: status => { if (status.phase === 'extracting') f.manager.cancel() } }), /cancel/i)
  assert.equal(f.manager.status().phase, 'cancelled')
  assert.deepEqual(await readdir(join(f.root, 'components')), [])
  assert.deepEqual(await readdir(join(f.root, 'cache')), [])
  await f.manager.prepare()
  assert.equal(f.manager.status().phase, 'ready')
})

test('the initial progress callback can cancel before any download', async t => {
  const f = await fixture(t)
  await assert.rejects(f.manager.prepare({ onProgress: status => {
    if (status.phase === 'checking') f.manager.cancel()
  } }), /cancel/i)
  assert.equal(f.downloads(), 0)
  assert.equal(f.manager.status().phase, 'cancelled')
  const retryPhases = []
  await f.manager.prepare({ onProgress: status => retryPhases.push(status.phase) })
  assert.equal(retryPhases[0], 'checking')
})

test('cancellation at activation progress leaves no published component and permits retry', async t => {
  const f = await fixture(t)
  await assert.rejects(f.manager.prepare({ onProgress: status => {
    if (status.phase === 'activating') f.manager.cancel()
  } }), /cancel/i)
  assert.equal(f.manager.status().phase, 'cancelled')
  assert.deepEqual(await readdir(join(f.root, 'components')), [])
  assert.deepEqual(await readdir(join(f.root, 'cache')), [])
  await f.manager.prepare()
  assert.equal(f.manager.status().phase, 'ready')
})

test('archive extractor preserves ordinary framework link metadata', { skip: process.platform === 'win32' ? 'Unix symlink and executable-mode acceptance requires a native Unix runner' : false }, async t => {
  const { extractBrowserComponentArchive } = await import(modulePath)
  const f = await fixture(t)
  const archive = join(f.root, 'framework.zip')
  const stage = join(f.root, 'framework')
  await mkdir(stage)
  await writeFile(archive, zipSync({ 'Versions/A/binary': [Buffer.from('executable'), { os: 3, attrs: 0x81ed0000 }], 'Versions/Current': [Buffer.from('A'), { os: 3, attrs: 0xa1ff0000 }] }))
  await extractBrowserComponentArchive(archive, stage)
  assert.equal(await readlink(join(stage, 'Versions/Current')), 'A')
  assert.equal((await stat(join(stage, 'Versions/A/binary'))).mode & 0o777, 0o755)
})

test('native Electron Node carrier prepares, repairs and validates opaque ASAR resources without changing process.noAsar', async t => {
  const require = createRequire(import.meta.url)
  // Native preview jobs reuse their just-built main executable. Fresh source
  // gates use the declared official NPM loader to prepare its prebuilt binary.
  const electronExecutable = process.env.DSH_BROWSER_COMPONENT_CARRIER ?? require('electron')
  assert.ok(typeof electronExecutable === 'string' && isAbsolute(electronExecutable), 'DSH_BROWSER_COMPONENT_CARRIER must be an absolute actual executable')
  assert.ok((await stat(electronExecutable)).isFile(), 'The native Electron carrier must exist')
  const root = await mkdtemp(join(tmpdir(), 'dsh-browser-electron-carrier-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const executable = process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron'
  const resource = process.platform === 'darwin' ? 'Electron.app/Contents/Resources/default_app.asar' : 'resources/default_app.asar'
  const bytes = Buffer.from(zipSync({ [executable]: Buffer.from('fixture executable'), version: Buffer.from('44.7.0'), [resource]: Buffer.from('opaque ASAR bytes') }))
  const archive = join(root, 'fixture.zip')
  await writeFile(archive, bytes)
  const artifact = { platform: process.platform, arch: process.arch, version: '44.7.0', executable, required: [executable, 'version', resource],
    url: 'https://github.com/electron/electron/releases/download/v44.7.0/test.zip', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  const carrier = join(root, 'carrier.mjs')
  await writeFile(carrier, `import assert from 'node:assert/strict';
import {createRequire} from 'node:module'; import {join,dirname} from 'node:path';
const raw=createRequire(import.meta.url)('original-fs');
assert.ok(process.versions.electron, 'Use a real native Electron carrier');
const originalNoAsar=process.noAsar;
const readFile=raw.promises.readFile;
raw.promises.readFile=(file,...args)=>{
  assert.doesNotMatch(String(file), /\\.zip(?:\\.part)?$/u, 'Extraction must read archive data through a stream');
  return readFile.call(raw.promises,file,...args);
};
const {createBrowserComponentManager}=await import(${JSON.stringify(modulePath.href)});
const root=${JSON.stringify(root)}, artifact=${JSON.stringify(artifact)};
let downloads=0;
const options={componentRoot:join(root,'components'),cacheRoot:join(root,'cache'),platform:process.platform,arch:process.arch,
 manifest:{schemaVersion:1,artifacts:[artifact]},fetch:async()=>{downloads++;return new Response(raw.readFileSync(${JSON.stringify(archive)}))}};
const initial=await createBrowserComponentManager(options).prepare();
const resource=join(initial.componentPath,${JSON.stringify(resource)});
assert.equal(raw.readFileSync(resource,'utf8'),'opaque ASAR bytes');
assert.equal((await raw.promises.stat(resource)).isFile(),true);
await raw.promises.writeFile(resource,'damaged ASAR resource');
await createBrowserComponentManager(options).prepare();
assert.equal(downloads,2,'A second manager must detect ASAR corruption and repair it');
assert.equal(raw.readFileSync(resource,'utf8'),'opaque ASAR bytes');
assert.deepEqual((await raw.promises.readdir(options.componentRoot)),[artifact.version+'-'+process.platform+'-'+process.arch], 'Replacement/temporary payloads containing ASAR must be cleaned');
await raw.promises.rm(options.cacheRoot,{recursive:true,force:true});
const offline=await createBrowserComponentManager({...options,fetch:()=>{throw Error('offline')}}).prepare();
assert.equal(offline.executablePath,initial.executablePath);
assert.equal(process.noAsar,originalNoAsar,'Never toggle the process-wide ASAR policy');
console.log(JSON.stringify({passed:true,electron:process.versions.electron,node:process.version,platform:process.platform,carrierExecutable:process.execPath,downloads,opaqueAsarValidated:true,offlineReady:true,noAsarUnchanged:true}));
`)
  const { stdout } = await promisify(execFile)(electronExecutable, [carrier], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024,
  }).catch(error => {
    const diagnostic = String(error.stderr ?? error.message).split(/\r?\n/u).filter(line => /^Error:|^\s+at file:/u.test(line)).join('\n')
    throw Error(`Native Electron component carrier failed: ${diagnostic || String(error.message).slice(0, 2000)}`)
  })
  const evidence = JSON.parse(stdout.trim().split(/\r?\n/u).at(-1))
  assert.equal(evidence.passed, true)
  assert.equal(evidence.electron, require('electron/package.json').version)
  assert.equal(evidence.platform, process.platform)
  assert.equal(evidence.downloads, 2)
  if (process.env.DSH_BROWSER_COMPONENT_CARRIER !== undefined) {
    assert.equal(await realpath(evidence.carrierExecutable), await realpath(process.env.DSH_BROWSER_COMPONENT_CARRIER), 'The actual carrier must be the explicitly selected packaged executable')
  }
})
