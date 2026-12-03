import assert from 'node:assert/strict'
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { BoundedLogStore, sanitizeLogLine } from '../src/log-store.mjs'

test('log sanitization removes common credential shapes', () => {
  assert.equal(
    sanitizeLogLine('Authorization: Bearer secret-token NPM_TOKEN=abc123 QQBOT_SECRET=qq-secret'),
    'Authorization: Bearer [redacted] NPM_TOKEN=[redacted] QQBOT_SECRET=[redacted]',
  )
})

test('runtime log files and older log tails mask the same credential formats', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-log-masking-'))
  const store = new BoundedLogStore({ directory })
  t.after(async () => {
    await store.close()
    await rm(directory, { recursive: true, force: true })
  })
  const jsonRecord = JSON.stringify({ refresh_token: 'sample"continuation', status: 'ready' })
  const lines = [
    'Authorization: Basic sampleAuth',
    'Cookie: session=sample; identity=second-sample',
    '[stdout] Cookie: first=sample; second=second-sample',
    '[stderr] Set-Cookie: test=sample; Path=/; other=second-sample',
    'NPM_TOKEN=[redacted]sampleSuffix',
    jsonRecord,
    'SERVICE_PASSWORD="sample phrase" stage=connecting',
    'https://sampleUser:samplePassword@stub.invalid/v1?key=sampleQuery&mode=list',
  ]
  await writeFile(store.path + '.1', lines.join('\n') + '\n')
  for (const line of lines) assert.equal(await store.append(line), true)
  const disk = await readFile(store.path, 'utf8')
  const tail = await store.tail()
  for (const text of [disk, tail]) {
    assert.doesNotMatch(text, /sample|continuation|phrase/u)
    assert.match(text, /Authorization: Basic \[redacted\]/u)
    assert.match(text, /"status":"ready"/u)
    assert.match(text, /stage=connecting/u)
    assert.match(text, /stub\.invalid\/v1\?key=\[redacted\]&mode=list/u)
  }
  assert.equal(tail, [disk.trimEnd(), disk.trimEnd()].join('\n'))
  assert.deepEqual(JSON.parse(sanitizeLogLine(jsonRecord)), { refresh_token: '[redacted]', status: 'ready' })
  assert.equal(sanitizeLogLine(tail), tail)
})

test('sensitive JSON values of any shape preserve adjacent fields and log framing', () => {
  for (const value of [null, 902, false, 'demo"suffix', { nested: ['a', { b: '} " ]' }] }, ['a', { b: [1, 2] }]]) {
    const line = '[stdout] ' + JSON.stringify({ request: { credential: value }, state: 'ready' })
    const expected = '[stdout] {"request":{"credential":"[redacted]"},"state":"ready"}'
    assert.equal(sanitizeLogLine(line), expected)
    assert.equal(sanitizeLogLine(expected), expected)
  }
  const line = '{"count":9007199254740993, "token" : null,"status":"ok"}'
  assert.equal(sanitizeLogLine(line), line.replace('null', '"[redacted]"'))
})

test('text assignments retain the next field and normal URL paths and query survive intact', () => {
  assert.equal(sanitizeLogLine('token=demo,stage=starting; busy=false'), 'token=[redacted],stage=starting; busy=false')
  const normal = 'url=https://host.invalid/path/info@v1?email=a@b.test retry=1 status=ready'
  assert.equal(sanitizeLogLine(normal), normal)
  assert.equal(sanitizeLogLine('token=test,suffix stage=ready'), 'token=[redacted] stage=ready')
  assert.equal(sanitizeLogLine('token=test"suffix stage=ready'), 'token=[redacted] stage=ready')
  const nested = 'auth_token={ "identity": [ "example", { "source": "private" } ] } stage=ready'
  assert.equal(sanitizeLogLine(nested), 'auth_token=[redacted] stage=ready')
})

test('empty assignments inside JSON strings preserve the closing quote and neighbouring values', () => {
  const line = '[stdout] {"note":"token=", "url":"https://example.invalid/?token=", "messages":["token: ","ok"], "n":9007199254740993}'
  assert.equal(sanitizeLogLine(line), line)
  assert.equal(sanitizeLogLine('token=",quoted-value" stage=ready'), 'token=[redacted] stage=ready')
  const escaped = JSON.stringify({ note: 'token="this value", stage=ready', count: 7 })
  assert.deepEqual(JSON.parse(sanitizeLogLine(escaped)), { note: 'token=[redacted], stage=ready', count: 7 })
})

test('quoted properties tolerate JSON whitespace before the colon and framed headers allow adjacent tags', () => {
  const line = '{"token"\n:\n {"value":"sample"},\n "state":"ok"}'
  assert.equal(sanitizeLogLine(line), '{"token"\n:\n "[redacted]",\n "state":"ok"}')
  assert.equal(sanitizeLogLine('[runtime][stdout] Cookie: first=demo; second=sample'), '[runtime][stdout] Cookie: [redacted]')
})

test('structured log messages containing Cookie headers remove every cookie and preserve other properties', () => {
  const meta = { message: 'Cookie: first=fixture-a; second=fixture-b', state: 'ready' }
  const safe = sanitizeLogLine(JSON.stringify(meta))
  assert.deepEqual(JSON.parse(safe), { message: 'Cookie: [redacted]', state: 'ready' })
  assert.equal(sanitizeLogLine(safe), safe)
  const nested = JSON.stringify({ message: JSON.stringify({ authorization: 'Bearer fixture', next: 2 }), state: 'ready' })
  const masked = JSON.parse(sanitizeLogLine(nested))
  assert.equal(masked.state, 'ready')
  assert.deepEqual(JSON.parse(masked.message), { authorization: '[redacted]', next: 2 })
})

test('legacy framed logs isolate partial structured values by stream, including across rotation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-log-framed-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new BoundedLogStore({ directory })
  await writeFile(store.path + '.1', '[stdout] {"credential": {\n[stderr] waiting for approval\n[stdout] "nested": [\n')
  await writeFile(store.path, '[updater] update ready\n[stdout] "private-fixture", {"note":"}"}\n[stdout] ]}, "public": 4}\n[stdout] completed\n')
  const tail = await store.tail()
  assert.doesNotMatch(tail, /private-fixture/u)
  assert.match(tail, /\[stderr\] waiting for approval/u)
  assert.match(tail, /\[updater\] update ready/u)
  assert.match(tail, /"public": 4/u)
  assert.match(tail, /\[stdout\] completed/u)
})

test('tail redacts a multiline structured secret before returning the requested last lines', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-log-structured-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new BoundedLogStore({ directory })
  const text = JSON.stringify({ token: { items: ['private-value', 'also-private'] }, state: 'ok' }, null, 2)
  await writeFile(store.path + '.1', text + '\n')
  const expected = JSON.stringify({ token: '[redacted]', state: 'ok' }, null, 2)
  assert.equal(await store.tail(20), expected)
  assert.equal(await store.tail(4), expected)
  assert.equal(sanitizeLogLine(expected), expected)
})

test('bounded log store rotates files and returns a recent tail', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-desktop-log-'))
  const handles = []
  const store = new BoundedLogStore({ directory, maxBytes: 48, maxFiles: 3, fileSystem: {
    mkdir, readFile, rename, rm, stat, writeFile,
    open: async (...args) => {
      const handle = await open(...args)
      handles.push(handle)
      return handle
    },
  } })
  try {
    for (let index = 0; index < 12; index += 1) {
      await store.append(`line-${String(index).padStart(2, '0')}-abcdefgh`)
    }
    const files = (await readdir(directory)).toSorted()
    assert.deepEqual(files, ['runtime.log', 'runtime.log.1', 'runtime.log.2'])
    for (const file of files) assert.ok((await stat(join(directory, file))).size <= 48)
    assert.match(await store.tail(3), /line-11/)
    assert.doesNotMatch(await readFile(join(directory, 'runtime.log'), 'utf8'), /secret-token/)
    assert.ok(handles.length > 1)
    assert.ok(handles.slice(0, -1).every(handle => handle.fd === -1), 'rotation releases each previous descriptor')
    assert.notEqual(handles.at(-1).fd, -1)
    assert.equal(await store.close(), true)
    assert.ok(handles.every(handle => handle.fd === -1), 'close releases the active descriptor before returning')
  } finally {
    await store.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('tail retries a snapshot crossed by rotation without blocking append or close', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-log-snapshot-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const readStarted = Promise.withResolvers()
  const releaseRead = Promise.withResolvers()
  let paused = false
  const store = new BoundedLogStore({ directory, maxBytes: 32, maxFiles: 3, fileSystem: {
    mkdir, open, rename, rm, stat, writeFile,
    async readFile(path, options) {
      const contents = await readFile(path, options)
      if (!paused && path.endsWith('.2')) {
        paused = true
        readStarted.resolve()
        await releaseRead.promise
      }
      return contents
    },
  } })
  const row = index => `line ${index}: ${'x'.repeat(18)}`
  for (const index of [1, 2, 3]) assert.equal(await store.append(row(index)), true)
  const snapshot = store.tail()
  const timer = new AbortController()
  try {
    await readStarted.promise
    const writes = (async () => [await store.append(row(4)), await store.close()])()
    assert.deepEqual(await Promise.race([writes, delay(1_000, 'blocked', { signal: timer.signal })]), [true, true])
    releaseRead.resolve()
    assert.equal(await snapshot, [2, 3, 4].map(row).join('\n'))
  } finally {
    timer.abort()
    releaseRead.resolve()
    await snapshot.catch(() => {})
    await store.close()
  }
})

test('a canceled log tail does not start any more reads', async () => {
  const firstRead = Promise.withResolvers()
  const gate = Promise.withResolvers()
  let readCount = 0
  const store = new BoundedLogStore({ directory: 'unused-log-test', maxFiles: 2, fileSystem: {
    async readFile() {
      readCount++
      firstRead.resolve()
      await gate.promise
      return '[startup] shell ready\n'
    },
  } })
  const abort = new AbortController()
  const snapshot = store.tail(20, { signal: abort.signal })
  await firstRead.promise
  abort.abort(new Error('diagnostic read canceled'))
  gate.resolve()
  await assert.rejects(snapshot, /diagnostic read canceled/u)
  assert.equal(readCount, 1)
})

test('tail waits for an accepted write but can stop waiting when canceled', async () => {
  const writeStarted = Promise.withResolvers()
  const releaseWrite = Promise.withResolvers()
  let reads = 0
  const store = new BoundedLogStore({ directory: 'unused-log-test', maxFiles: 1, fileSystem: {
    mkdir: async () => {},
    stat: async () => ({ size: 0 }),
    open: async () => ({
      appendFile: async () => { writeStarted.resolve(); await releaseWrite.promise },
      close: async () => {},
    }),
    readFile: async () => { reads++; return 'accepted record\n' },
  } })
  const writing = store.append('accepted record')
  await writeStarted.promise
  const abort = new AbortController()
  const timer = new AbortController()
  const snapshot = store.tail(20, { signal: abort.signal })
  try {
    abort.abort(new Error('stop awaiting log writes'))
    await assert.rejects(Promise.race([snapshot, delay(1_000, 'blocked', { signal: timer.signal })]), /stop awaiting log writes/u)
    assert.equal(reads, 0)
  } finally {
    timer.abort()
    releaseWrite.resolve()
    await writing
    await store.close()
  }
  assert.equal(await store.tail(), 'accepted record')
})

test('persistent single-file rotation stops after a bounded number of snapshot reads', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-log-snapshot-churn-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  let reads = 0
  const entry = index => `sample ${index}: ${'x'.repeat(18)}`
  const store = new BoundedLogStore({ directory, maxBytes: 32, maxFiles: 1, fileSystem: {
    mkdir, open, rename, rm, stat, writeFile,
    async readFile(path, options) {
      const contents = await readFile(path, options)
      assert.equal(await store.append(entry(++reads)), true)
      return contents
    },
  } })
  assert.equal(await store.append(entry(0)), true)
  try {
    await assert.rejects(store.tail(), /kept rotating/u)
    assert.equal(reads, 3)
  } finally {
    await store.close()
  }
  assert.equal(await readFile(store.path, 'utf8'), entry(3) + '\n')
})

test('the byte limit keeps truncated log records valid UTF-8', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-log-utf8-'))
  const store = new BoundedLogStore({ directory, maxBytes: 32 })
  t.after(async () => {
    await store.close()
    await rm(directory, { recursive: true, force: true })
  })
  assert.equal(await store.append('文'.repeat(20)), true)
  await store.close()

  const bytes = await readFile(store.path)
  assert.ok(bytes.byteLength <= 32)
  assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(bytes), `${'文'.repeat(10)}\n`)
})

test('bounded log store isolates a write failure and retries after the path recovers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-log-recovery-'))
  const directory = join(root, 'logs')
  const store = new BoundedLogStore({ directory })
  try {
    await writeFile(directory, 'temporarily occupied by a file')

    assert.equal(await store.append('unavailable'), false)

    await rm(directory, { force: true })
    assert.equal(await store.append('recovered'), true)
    assert.equal(await store.tail(), 'recovered')
  } finally {
    await store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('bounded log store reuses directory and size metadata between appends', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-desktop-log-cache-'))
  const calls = { mkdir: 0, stat: 0, open: 0, close: 0 }
  const fileSystem = {
    mkdir: async (...args) => {
      calls.mkdir += 1
      return mkdir(...args)
    },
    readFile,
    readdir,
    open: async (...args) => {
      calls.open += 1
      const handle = await open(...args)
      return {
        appendFile: entry => handle.appendFile(entry),
        close: async () => { calls.close += 1; await handle.close() },
      }
    },
    rename,
    rm,
    stat: async (...args) => {
      calls.stat += 1
      return stat(...args)
    },
    writeFile,
  }
  const store = new BoundedLogStore({ directory, fileSystem })
  try {
    assert.equal(await store.append('first'), true)
    assert.equal(await store.append('second'), true)
    assert.deepEqual(calls, { mkdir: 1, stat: 1, open: 1, close: 0 })
    assert.equal(await store.close(), true)
    assert.deepEqual(calls, { mkdir: 1, stat: 1, open: 1, close: 1 })
    store.resume()
    assert.equal(await store.append('third'), true)
    assert.equal(await store.close(), true)
    assert.equal(calls.open, 2)
    assert.equal(calls.close, 2)
    assert.equal(await store.tail(), 'first\nsecond\nthird')
  } finally {
    await store.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('terminal log close rejects late producers and waits for every accepted write', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-log-terminal-'))
  let release, entered
  const gate = new Promise(resolve => { release = resolve })
  const writing = new Promise(resolve => { entered = resolve })
  let writes = 0
  const store = new BoundedLogStore({ directory: root, fileSystem: {
    mkdir, readFile, rename, rm, stat, writeFile,
    open: async (...args) => {
      const handle = await open(...args)
      return {
        appendFile: async entry => { writes += 1; entered(); await gate; await handle.appendFile(entry) },
        close: () => handle.close(),
      }
    },
  } })
  try {
    const append = store.append('last accepted runtime stderr')
    await writing
    assert.equal(typeof store.close, 'function', 'a logger needs a terminal drain barrier')
    let closed = false
    const closing = store.close()
    assert.equal(store.close(), closing, 'terminal close must be idempotent')
    void closing.then(() => { closed = true })
    assert.equal(await store.append('late renderer callback'), false)
    await Promise.resolve()
    assert.equal(closed, false, 'the pending native write still belongs to the application')
    release()
    assert.equal(await append, true)
    assert.equal(await closing, true)
    assert.equal(writes, 1)
    assert.equal(await readFile(store.path, 'utf8'), 'last accepted runtime stderr\n')
    store.resume()
    assert.equal(await store.append('quit was cancelled'), true)
    assert.equal(writes, 2)
    await store.close()
  } finally {
    release()
    await store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('terminal log close reports a settled write failure separately from pending I/O and can resume', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-log-terminal-error-'))
  const directory = join(root, 'occupied')
  const store = new BoundedLogStore({ directory })
  try {
    await writeFile(directory, 'not a directory')
    assert.equal(await store.append('failed'), false)
    const failure = store.lastWriteError
    assert.ok(failure)
    assert.equal(await store.close(), false, 'failure is settled, not a successful write')
    assert.equal(store.lastWriteError, failure)
    assert.equal(await store.append('late'), false)
    await rm(directory)
    store.resume()
    assert.equal(await store.append('recovered'), true)
    assert.equal(await store.close(), true)
    assert.equal(await readFile(store.path, 'utf8'), 'recovered\n')
  } finally {
    await store.close()
    await rm(root, { recursive: true, force: true })
  }
})
