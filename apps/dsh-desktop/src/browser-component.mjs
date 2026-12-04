import { createHash, randomUUID } from 'node:crypto'
import { readFileSync as readBundledManifest } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve, relative, isAbsolute, sep } from 'node:path'
import { setTimeout as delay, setImmediate as nextTurn } from 'node:timers/promises'
import { Unzip, UnzipInflate } from 'fflate'

import { boundedResponseChunks, discardResponseBody, fetchResponseUntilAbort, ResponseBodyLimitError } from './bounded-response-body.mjs'
import { writeFileChunk } from './write-file-chunk.mjs'
import { readZipCentralEntries } from './zip-central-directory.mjs'

// Component .asar resources are opaque payload files, including while incomplete
// or damaged. Electron's documented original-fs bypasses its virtual archive
// filesystem for every component operation without changing process.noAsar.
const componentFs = createRequire(import.meta.url)(process.versions.electron ? 'original-fs' : 'node:fs')
const { openSync, writeFileSync, closeSync, mkdirSync, chmodSync, createReadStream } = componentFs
const { open, mkdir, readFile, writeFile, rename, rm, stat, lstat, readlink, symlink } = componentFs.promises

// Keep the application's own support manifest ASAR-aware when this module is
// imported from the packaged app archive.
export const browserComponentManifest = JSON.parse(readBundledManifest(new URL('../runtime-support/browser-component.json', import.meta.url), 'utf8'))
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const receiptName = '.desktop-component.json'
const DOWNLOAD_IDLE_TIMEOUT_MS = 20_000
const PRIMARY_WITH_MIRROR_TIMEOUT_MS = 8_000
const ZIP_CHUNK_BYTES = 256 * 1024
const BROWSER_ZIP_FORMAT = Object.freeze({
  label: 'browser component ZIP',
  missingDirectory: 'invalid browser component ZIP directory',
  unsupportedZip64: 'browser component ZIP64 archives are not supported',
  unsupportedEncoding: 'browser component ZIP encrypted or unsupported entries are not allowed',
  forbiddenFlags: 0x0001,
})

function childPath(root, name) {
  if (typeof name !== 'string' || !name || name.includes('\\') || name.includes(':') || name.includes('\0') || name.split('/').includes('..') || isAbsolute(name)) throw Error('unsafe browser component path')
  const target = resolve(root, name)
  const rel = relative(root, target)
  if (!rel || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw Error('unsafe browser component path')
  return target
}

async function browserZipMetadata(handle, archiveSize, signal) {
  const directory = await readZipCentralEntries(handle, archiveSize, 100_000, BROWSER_ZIP_FORMAT, {
    maxDirectoryBytes: 16 * 1024 * 1024, signal,
  })
  const entries = new Map()
  let total = 0
  for (const { rawName, size, externalAttributes } of directory) {
    const name = rawName.toString('utf8')
    if (entries.has(name) || name === receiptName) throw Error('duplicate/reserved browser component ZIP entry')
    total += size
    if (total > 2 * 1024 ** 3) throw Error('browser component ZIP exceeds extraction limit')
    entries.set(name, { mode: externalAttributes >>> 16, size })
  }
  return entries
}

/** Stream inflate in bounded chunks, preserving Unix executable modes and macOS framework links. */
export async function extractBrowserComponentArchive(archivePath, destination, { signal, expectedArchive } = {}) {
  signal?.throwIfAborted()
  const handle = await open(archivePath, 'r')
  try {
    const original = await handle.stat({ bigint: true })
    const archiveSize = Number(original.size)
    if (!original.isFile() || !Number.isSafeInteger(archiveSize) || (expectedArchive && expectedArchive.size !== archiveSize)) {
      throw Error('browser component archive size mismatch')
    }
    const entries = await browserZipMetadata(handle, archiveSize, signal)
    return await extractBrowserZipEntries(handle, original, archiveSize, entries, destination, signal, expectedArchive)
  } finally {
    await handle.close()
  }
}

async function extractBrowserZipEntries(handle, original, archiveSize, entries, destination, signal, expectedArchive) {
  const links = new Set()
  for (const [name, info] of entries) {
    childPath(destination, name)
    if ((info.mode & 0xf000) === 0xa000) links.add(name)
  }
  if (links.size) {
    for (const name of entries.keys()) {
      for (let slash = name.indexOf('/'); slash !== -1; slash = name.indexOf('/', slash + 1)) {
        if (links.has(name.slice(0, slash))) throw Error('browser component ZIP writes through a symlink')
      }
    }
  }
  const descriptors = new Set()
  const records = []
  let failure
  let completed = 0
  const unzip = new Unzip(file => {
    try {
      const info = entries.get(file.name)
      if (!info) throw Error('unlisted browser component ZIP entry')
      const path = childPath(destination, file.name)
      const isLink = (info.mode & 0xf000) === 0xa000
      if (file.name.endsWith('/')) {
        mkdirSync(path, { recursive: true })
        completed++
        file.ondata = error => { if (error) failure = error }
        file.start()
        return
      }
      mkdirSync(dirname(path), { recursive: true })
      const fd = isLink ? undefined : openSync(path, 'wx', info.mode & 0o777 || 0o644)
      if (fd !== undefined) descriptors.add(fd)
      const hash = createHash('sha256')
      const chunks = []
      let size = 0
      file.ondata = (error, chunk, final) => {
        if (error) { failure = error; return }
        size += chunk.length
        if (size > info.size) { failure = Error('browser component ZIP size mismatch'); file.terminate(); return }
        hash.update(chunk)
        if (isLink) chunks.push(Buffer.from(chunk))
        else writeFileSync(fd, chunk)
        if (final) {
          if (size !== info.size) { failure = Error('browser component ZIP size mismatch'); return }
          if (fd !== undefined) { closeSync(fd); descriptors.delete(fd); if (process.platform !== 'win32') chmodSync(path, info.mode & 0o777 || 0o644) }
          records.push({ path: file.name, size, sha256: hash.digest('hex'), ...(isLink ? { link: Buffer.concat(chunks).toString('utf8') } : {}) })
          completed++
        }
      }
      file.start()
    } catch (error) { failure = error }
  })
  unzip.register(UnzipInflate)
  const archiveHash = expectedArchive && createHash('sha256')
  try {
    let receivedBytes = 0
    for await (const chunk of handle.createReadStream({
      start: 0, end: archiveSize - 1, autoClose: false, highWaterMark: ZIP_CHUNK_BYTES, signal,
    })) {
      signal?.throwIfAborted()
      archiveHash?.update(chunk)
      receivedBytes += chunk.byteLength
      unzip.push(chunk, receivedBytes === archiveSize)
      if (failure) throw failure
      await nextTurn()
    }
    if (receivedBytes !== archiveSize) throw Error('browser component archive size mismatch')
    if (archiveHash && archiveHash.digest('hex') !== expectedArchive.sha256) throw Error('browser component SHA256 mismatch')
    const current = await handle.stat({ bigint: true })
    if (original.size !== current.size || original.mtimeNs !== current.mtimeNs || original.ctimeNs !== current.ctimeNs) {
      throw Error('browser component archive changed during extraction')
    }
    signal?.throwIfAborted()
    if (completed !== entries.size) throw Error('incomplete browser component ZIP')
    for (const record of records.filter(record => record.link !== undefined)) {
      const path = childPath(destination, record.path)
      const target = resolve(dirname(path), record.link)
      if (isAbsolute(record.link) || relative(destination, target).startsWith('..') || record.link.includes('\\')) throw Error('unsafe browser component symlink')
      await symlink(record.link, path)
    }
    return records
  } finally { for (const fd of descriptors) closeSync(fd) }
}

class BrowserDownloadError extends Error {}

export function browserComponentPaths(home, env = process.env) {
  return {
    componentRoot: env.DSH_DESKTOP_BROWSER_COMPONENT_ROOT || join(home, 'desktop-components', 'browser-electron'),
    cacheRoot: env.DSH_DESKTOP_BROWSER_COMPONENT_CACHE || join(home, 'cache', 'browser-component'),
  }
}

/** Persistent activation and disposable downloads must have disjoint roots. */
export function createBrowserComponentManager({ componentRoot, cacheRoot, manifest = browserComponentManifest, platform = process.platform, arch = process.arch, fetch: fetchArchive = globalThis.fetch } = {}) {
  if (!componentRoot || !cacheRoot) throw Error('browser component requires persistent and cache roots')
  componentRoot = resolve(componentRoot)
  cacheRoot = resolve(cacheRoot)
  const nested = (a, b) => { const rel = relative(a, b); return !rel || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel)) }
  if (nested(componentRoot, cacheRoot) || nested(cacheRoot, componentRoot)) throw Error('browser component and cache roots must be separate')
  const artifact = manifest.artifacts?.find(item => item.platform === platform && item.arch === arch)
  if (!artifact) throw Error(`unsupported browser component platform/architecture: ${platform}/${arch}`)
  const upstream = `https://github.com/electron/electron/releases/download/v${artifact.version}/`
  if (manifest.schemaVersion !== 1 || !/^\d+\.\d+\.\d+$/.test(artifact.version) || !/^[a-f0-9]{64}$/.test(artifact.sha256) || !Number.isSafeInteger(artifact.size) || artifact.size < 1 || !artifact.url.startsWith(upstream)) throw Error('invalid browser component manifest')
  const filename = artifact.url.slice(upstream.length)
  if (artifact.mirrorUrl !== undefined && (!/^[a-zA-Z0-9._-]+\.zip$/u.test(filename) ||
    artifact.mirrorUrl !== `https://registry.npmmirror.com/-/binary/electron/v${artifact.version}/${filename}`)) throw Error('invalid browser component mirror')
  const key = `${artifact.version}-${platform}-${arch}`
  const componentPath = childPath(componentRoot, key)
  const executablePath = childPath(componentPath, artifact.executable)
  for (const name of artifact.required ?? []) childPath(componentPath, name)
  const result = { executablePath, componentPath, version: artifact.version, platform, arch }
  let state = { phase: 'idle', receivedBytes: 0, totalBytes: artifact.size, version: artifact.version, platform, arch }
  let active
  const notify = listener => { try { listener({ ...state }) } catch {} }
  const publish = patch => {
    state = { ...state, ...patch }
    for (const listener of [...active.listeners]) notify(listener)
  }
  async function validActivation() {
    try {
      const receipt = JSON.parse(await readFile(join(componentPath, receiptName), 'utf8'))
      if (receipt.sha256 !== artifact.sha256 || receipt.version !== artifact.version || receipt.platform !== platform || receipt.arch !== arch || !Array.isArray(receipt.files) || !receipt.files.length) return false
      const names = new Set(receipt.files.map(file => file.path))
      if (![artifact.executable, 'version', ...(artifact.required ?? [])].every(name => names.has(name))) return false
      for (const file of receipt.files) {
        const path = childPath(componentPath, file.path)
        const info = await lstat(path)
        if (file.link !== undefined) {
          if (!info.isSymbolicLink() || await readlink(path) !== file.link) return false
        } else if (!info.isFile() || info.size !== file.size || digest(await readFile(path)) !== file.sha256) return false
      }
      return (await readFile(join(componentPath, 'version'), 'utf8')).trim().replace(/^v/, '') === artifact.version
    } catch { return false }
  }
  async function lock(signal) {
    const path = childPath(componentRoot, `${key}.lock`)
    const token = randomUUID()
    for (;;) {
      signal.throwIfAborted()
      try {
        await mkdir(path)
        await writeFile(join(path, 'owner.json'), JSON.stringify({ pid: process.pid, token }))
        return async () => {
          try { if (JSON.parse(await readFile(join(path, 'owner.json'), 'utf8')).token === token) await rm(path, { recursive: true, force: true }) } catch {}
        }
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
        try {
          const owner = JSON.parse(await readFile(join(path, 'owner.json'), 'utf8'))
          if (!Number.isInteger(owner.pid) || owner.pid < 1) throw Error('invalid browser lock owner')
          try { process.kill(owner.pid, 0) } catch (cause) {
            if (cause.code === 'ESRCH') { await rm(path, { recursive: true, force: true }); continue }
          }
        } catch {
          if (Date.now() - (await stat(path).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs > 30000) { await rm(path, { recursive: true, force: true }); continue }
        }
        publish({ phase: 'waiting' })
        await delay(100, undefined, { signal })
      }
    }
  }
  async function verifyArchive(body, archive, write, signal) {
    let receivedBytes = 0
    const hash = createHash('sha256')
    const handle = write ? await open(archive, 'wx') : undefined
    try {
      for await (const chunk of body) {
        signal.throwIfAborted()
        receivedBytes += chunk.length
        if (receivedBytes > artifact.size) throw Error('browser component archive size mismatch')
        if (handle) await writeFileChunk(handle, chunk, signal)
        hash.update(chunk)
        publish({ phase: 'downloading', receivedBytes })
      }
    } finally { await handle?.close() }
    signal.throwIfAborted()
    if (receivedBytes !== artifact.size) {
      if (write) throw new BrowserDownloadError('browser component download ended early')
      throw Error('browser component archive size mismatch')
    }
    publish({ phase: 'verifying' })
    if (hash.digest('hex') !== artifact.sha256) throw Error('browser component SHA256 mismatch')
  }
  async function downloadArchive(url, archive, signal) {
    const stalled = new AbortController()
    const downloadSignal = AbortSignal.any([signal, stalled.signal])
    let timer
    let response
    const setBudget = (milliseconds = DOWNLOAD_IDLE_TIMEOUT_MS) => {
      clearTimeout(timer)
      timer = setTimeout(() => stalled.abort(Error('browser component download timed out')), milliseconds)
      timer.unref()
    }
    async function* downloadChunks() {
      try {
        setBudget()
        for await (const chunk of boundedResponseChunks(response, { maxBytes: artifact.size, signal: downloadSignal })) {
          clearTimeout(timer)
          yield chunk
          setBudget()
        }
      } catch (error) {
        if (error instanceof ResponseBodyLimitError) throw Error('browser component archive size mismatch', { cause: error })
        throw new BrowserDownloadError(String(error?.message ?? error), { cause: error })
      } finally {
        clearTimeout(timer)
      }
    }
    try {
      setBudget(artifact.mirrorUrl && url === artifact.url ? PRIMARY_WITH_MIRROR_TIMEOUT_MS : DOWNLOAD_IDLE_TIMEOUT_MS)
      try { response = await fetchResponseUntilAbort(() => fetchArchive(url, { signal: downloadSignal, redirect: 'follow' }), downloadSignal) }
      catch (error) { throw new BrowserDownloadError(String(error?.message ?? error), { cause: error }) }
      clearTimeout(timer)
      if (!response.ok || !response.body) {
        throw new BrowserDownloadError(`browser component download failed: HTTP ${response.status}`)
      }
      await verifyArchive(downloadChunks(), archive, true, downloadSignal)
    } finally {
      clearTimeout(timer)
      discardResponseBody(response)
      stalled.abort()
    }
  }
  async function run(signal, archivePath) {
    let unlock
    let stage
    let archive
    let ownsArchive = false
    let old
    let activated = false
    try {
      signal.throwIfAborted()
      await mkdir(componentRoot, { recursive: true })
      unlock = await lock(signal)
      if (await validActivation()) { signal.throwIfAborted(); publish({ phase: 'ready', receivedBytes: artifact.size }); return result }
      await mkdir(cacheRoot, { recursive: true })
      archive = archivePath ? resolve(archivePath) : childPath(cacheRoot, `${key}-${randomUUID()}.zip.part`)
      ownsArchive = !archivePath
      stage = childPath(componentRoot, `${key}-${randomUUID()}.staging`)
      publish({ phase: 'downloading' })
      if (archivePath) await verifyArchive(createReadStream(archive, { signal }), archive, false, signal)
      else {
        try {
          await downloadArchive(artifact.url, archive, signal)
        } catch (error) {
          signal.throwIfAborted()
          if (!(error instanceof BrowserDownloadError) || !artifact.mirrorUrl) throw error
          await rm(archive, { force: true })
          publish({ phase: 'downloading', receivedBytes: 0 })
          await downloadArchive(artifact.mirrorUrl, archive, signal)
        }
      }
      signal.throwIfAborted()
      publish({ phase: 'extracting' })
      await mkdir(stage)
      const files = await extractBrowserComponentArchive(archive, stage, { signal, expectedArchive: artifact })
      for (const name of [artifact.executable, 'version', ...(artifact.required ?? [])]) if (!files.some(file => file.path === name && file.link === undefined)) throw Error(`incomplete browser component: ${name}`)
      if ((await readFile(join(stage, 'version'), 'utf8')).trim().replace(/^v/, '') !== artifact.version) throw Error('browser component version mismatch')
      await writeFile(join(stage, receiptName), JSON.stringify({ ...result, executablePath: undefined, componentPath: undefined, sha256: artifact.sha256, files }))
      signal.throwIfAborted()
      publish({ phase: 'activating' })
      try {
        await lstat(componentPath)
        signal.throwIfAborted()
        const displaced = childPath(componentRoot, `${key}-${randomUUID()}.replaced`)
        await rename(componentPath, displaced)
        old = displaced
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      try {
        signal.throwIfAborted()
        await rename(stage, componentPath)
        stage = undefined
      } catch (error) {
        if (old) {
          await rename(old, componentPath)
          old = undefined
        }
        throw error
      }
      activated = true
      publish({ phase: 'ready' })
      return result
    } catch (error) {
      publish({ phase: signal.aborted ? 'cancelled' : 'error', error: signal.aborted ? 'Browser component preparation cancelled' : String(error.message ?? error) })
      throw error
    } finally {
      if (ownsArchive && archive) await rm(archive, { force: true }).catch(() => {})
      if (stage) await rm(stage, { recursive: true, force: true }).catch(() => {})
      // A failed restore leaves the previous payload available for recovery.
      if (old && activated) await rm(old, { recursive: true, force: true }).catch(() => {})
      await unlock?.()
    }
  }
  return {
    status: () => ({ ...state }),
    cancel: () => active?.controller.abort(new Error('Browser component preparation cancelled')),
    // Cancellation is operation-wide: all callers observe the same preparation.
    prepare({ signal, onProgress, archivePath } = {}) {
      if (signal?.aborted) return Promise.reject(signal.reason)
      let completion
      if (!active) {
        completion = Promise.withResolvers()
        active = { promise: completion.promise, controller: new AbortController(), listeners: new Set() }
      }
      const operation = active
      const abort = () => operation.controller.abort(signal.reason)
      signal?.addEventListener('abort', abort, { once: true })
      const newListener = onProgress && !operation.listeners.has(onProgress)
      if (newListener) operation.listeners.add(onProgress)
      // Register the operation before notifying callers. Progress listeners can
      // join or cancel synchronously, even before the first filesystem access.
      if (completion) {
        publish({ phase: 'checking', error: null, receivedBytes: 0 })
        void run(operation.controller.signal, archivePath)
          .finally(() => { active = undefined })
          .then(completion.resolve, completion.reject)
      } else if (newListener) {
        notify(onProgress)
      }
      return operation.promise.finally(() => {
        signal?.removeEventListener('abort', abort)
        if (onProgress) operation.listeners.delete(onProgress)
      })
    },
  }
}
