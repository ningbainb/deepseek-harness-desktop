import assert from 'node:assert/strict'
import test from 'node:test'
import { createConnection, createServer } from 'node:net'
import { EventEmitter, once } from 'node:events'
import { PassThrough } from 'node:stream'
import { spawn } from 'node:child_process'
import { DshRuntimeController } from '../src/runtime-controller.mjs'
import { MAX_POSIX_PIPE_ADDRESS_BYTES } from '../src/runtime-pipe.mjs'
import {
  createRuntimeShutdownControl, consumeRuntimeShutdownControl, listenRuntimeShutdownControl, requestRuntimeShutdown,
  requestRuntimeRelocationShutdown, RUNTIME_SHUTDOWN_CONTROL_ENV,
} from '../src/runtime-shutdown-control.mjs'

test('private shutdown capability is unique per child and consumed before environment inheritance', () => {
  const first = createRuntimeShutdownControl()
  const second = createRuntimeShutdownControl()
  assert.notEqual(first.path, second.path)
  assert.notEqual(first.token, second.token)
  const environment = { [RUNTIME_SHUTDOWN_CONTROL_ENV]: JSON.stringify(first), KEEP: 'normal' }
  assert.deepEqual(consumeRuntimeShutdownControl(environment), first)
  assert.deepEqual(environment, { KEEP: 'normal' })
  for (const value of ['invalid', JSON.stringify({ ...first, path: 'C:/user/data' }), JSON.stringify({ ...first, token: 'short' }),
    JSON.stringify({ ...first, path: `${first.path}\n` }), JSON.stringify({ ...first, token: `${first.token}\n` })]) {
    const invalid = { [RUNTIME_SHUTDOWN_CONTROL_ENV]: value }
    assert.throws(() => consumeRuntimeShutdownControl(invalid), /Invalid Desktop shutdown control/)
    assert.deepEqual(invalid, {})
  }
})

test('shutdown control derives and validates bounded POSIX paths from the same directory', () => {
  for (const [temporaryDirectory, expectedDirectory] of [['/private/tmp', '/private/tmp'], [`/var/tmp/${'界'.repeat(18)}`, '/tmp']]) {
    const inputs = { platform: 'darwin', temporaryDirectory }
    const control = createRuntimeShutdownControl(inputs.platform, inputs)
    assert.equal(control.path.slice(0, control.path.lastIndexOf('/')), expectedDirectory)
    assert.match(control.path, /\/dsh-stop-[a-f0-9]{32}\.sock$/u)
    assert.ok(Buffer.byteLength(control.path, 'utf8') <= MAX_POSIX_PIPE_ADDRESS_BYTES)
    const environment = { [RUNTIME_SHUTDOWN_CONTROL_ENV]: JSON.stringify(control) }
    assert.deepEqual(consumeRuntimeShutdownControl(environment, inputs), control)
    assert.deepEqual(environment, {})
    for (const path of [control.path.replace(expectedDirectory, '/other/tmp'), control.path.replace('dsh-stop-', 'dsh-desktop-')]) {
      assert.throws(() => consumeRuntimeShutdownControl({
        [RUNTIME_SHUTDOWN_CONTROL_ENV]: JSON.stringify({ ...control, path }),
      }, inputs), /Invalid Desktop shutdown control/)
    }
  }
})

test('authenticated stop waits for cleanup, refuses other capabilities and is single use', async () => {
  const control = createRuntimeShutdownControl()
  let stopCount = 0
  let release
  const cleanup = new Promise(resolve => { release = resolve })
  const dispose = await listenRuntimeShutdownControl(control, async () => { stopCount += 1; await cleanup })
  try {
    assert.equal(await requestRuntimeShutdown({ ...control, token: '0'.repeat(64) }), false)
    assert.equal(stopCount, 0)
    let completed = false
    const pending = requestRuntimeShutdown(control).then(value => { completed = true; return value })
    while (!stopCount) await new Promise(resolve => setTimeout(resolve, 5))
    assert.equal(completed, false)
    release()
    assert.equal(await pending, true)
    assert.equal(stopCount, 1)
    assert.equal(await requestRuntimeShutdown(control), false)
  } finally { release(); dispose() }
})


test('keeps the Runtime alive while the client receives the completed cleanup acknowledgement', { timeout: 5000 }, async () => {
  const control = createRuntimeShutdownControl()
  let stopped = false
  let finish
  const closed = new Promise(resolve => { finish = resolve })
  const dispose = await listenRuntimeShutdownControl(control, async () => {}, {
    onStopped: () => { stopped = true; finish() },
  })
  const client = createConnection({ path: control.path, allowHalfOpen: true })
  try {
    await once(client, 'connect')
    const reply = once(client, 'data')
    client.write(`stop ${control.token}\n`)
    const [data] = await reply
    assert.equal(data.toString('utf8'), 'stopped\n')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(stopped, false, 'the receiver still owns the open acknowledgement pipe')
    client.destroy()
    await closed
    assert.equal(stopped, true)
  } finally {
    client.destroy()
    dispose()
  }
})

test('failed, missing and hung control servers do not acknowledge a graceful shutdown', async () => {
  const absent = createRuntimeShutdownControl()
  assert.equal(await requestRuntimeShutdown(absent, 50), false)
  for (const shutdown of [() => { throw new Error('cleanup failed') }, () => new Promise(() => {})]) {
    const control = createRuntimeShutdownControl()
    const dispose = await listenRuntimeShutdownControl(control, shutdown)
    try { assert.equal(await requestRuntimeShutdown(control, 100), false) } finally { dispose() }
  }
})

test('relocation returns the catalog only after authenticated cleanup completes', { timeout: 5000 }, async () => {
  const control = createRuntimeShutdownControl()
  const catalog = { version: 1, tags: ['a'.repeat(64)] }
  const { promise: entered, resolve: enter } = Promise.withResolvers()
  const { promise: released, resolve: release } = Promise.withResolvers()
  const { promise: stopped, resolve: stop } = Promise.withResolvers()
  let runtimeStopped = false
  const dispose = await listenRuntimeShutdownControl(control, () => assert.fail('relocation used ordinary shutdown'), {
    relocate: async () => { enter(); await released; return catalog },
    onStopped: () => { runtimeStopped = true; stop() },
  })
  const client = createConnection(control.path)
  try {
    await once(client, 'connect')
    let acknowledged = false
    const response = once(client, 'data').then(([reply]) => { acknowledged = true; return reply.toString() })
    const disconnected = once(client, 'close').then(() => false)
    client.write(`relocate ${control.token}\n`)
    assert.equal(await Promise.race([entered.then(() => true), disconnected]), true)
    assert.equal(acknowledged, false)
    release()
    assert.equal(await response, JSON.stringify({ catalog }) + '\n')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(runtimeStopped, false)
    client.destroy()
    await stopped
  } finally { release(); client.destroy(); dispose() }
})

test('relocation reports null after orderly cleanup without a catalog', async () => {
  const control = createRuntimeShutdownControl()
  const dispose = await listenRuntimeShutdownControl(control, () => assert.fail('relocation used ordinary shutdown'), {
    relocate: async () => undefined,
  })
  try { assert.deepEqual(await requestRuntimeRelocationShutdown(control), { catalog: null }) } finally { dispose() }
})

test('relocation rejects unauthorized or malformed requests while preserving the plain stop acknowledgement', { timeout: 5000 }, async () => {
  const control = createRuntimeShutdownControl()
  let stops = 0
  const dispose = await listenRuntimeShutdownControl(control, () => { stops += 1 }, {
    relocate: () => assert.fail('unauthorized request admitted'),
  })
  try {
    const wrongToken = (control.token[0] === 'a' ? 'b' : 'a') + control.token.slice(1)
    assert.equal(await requestRuntimeRelocationShutdown({ ...control, token: wrongToken }), undefined)
    const malformed = createConnection(control.path)
    await once(malformed, 'connect')
    malformed.end(`relocate ${control.token}\n\n`)
    await once(malformed, 'close')
    const plain = createConnection(control.path)
    try {
      await once(plain, 'connect')
      const reply = once(plain, 'data')
      plain.write(`stop ${control.token}\n`)
      assert.equal((await reply)[0].toString(), 'stopped\n')
      assert.equal(stops, 1)
    } finally { plain.destroy() }
  } finally { dispose() }
})

test('ordinary shutdown controls without a relocation callback reject relocation', async () => {
  const control = createRuntimeShutdownControl()
  let stops = 0
  const dispose = await listenRuntimeShutdownControl(control, () => { stops += 1 })
  try {
    assert.equal(await requestRuntimeRelocationShutdown(control), undefined)
    assert.equal(stops, 0)
    assert.equal(await requestRuntimeShutdown(control), true)
    assert.equal(stops, 1)
  } finally { dispose() }
})

test('relocation accepts a fragmented catalog frame across a multibyte character', async () => {
  const control = createRuntimeShutdownControl()
  const reply = Buffer.from('{"catalog":{"label":"中文"}}\n')
  const split = reply.indexOf(Buffer.from('中')) + 1
  const server = createServer(socket => socket.once('data', () => {
    socket.write(reply.subarray(0, split), () => setImmediate(() => socket.end(reply.subarray(split))))
  }))
  server.listen(control.path)
  await once(server, 'listening')
  try {
    assert.deepEqual(await requestRuntimeRelocationShutdown(control), { catalog: { label: '中文' } })
  } finally { server.close() }
})

test('relocation rejects malformed replies and a pipe closed before the complete frame', async () => {
  for (const reply of ['stopped\n', '{"catalog":[]}\n', '{"catalog":null,"extra":1}\n', '{"catalog":null}\nextra', '{"catalog":null}']) {
    const control = createRuntimeShutdownControl()
    const server = createServer(socket => socket.once('data', () => socket.end(reply)))
    server.listen(control.path)
    await once(server, 'listening')
    try { assert.equal(await requestRuntimeRelocationShutdown(control, 500), undefined, reply) } finally { server.close() }
  }
})

test('relocation does not acknowledge failed or timed out cleanup', async () => {
  for (const relocate of [async () => { throw new Error('cleanup failed') }, () => new Promise(() => {})]) {
    const control = createRuntimeShutdownControl()
    const dispose = await listenRuntimeShutdownControl(control, () => assert.fail('relocation used ordinary shutdown'), { relocate })
    try { assert.equal(await requestRuntimeRelocationShutdown(control, 100), undefined) } finally { dispose() }
  }
})

test('overlong and arbitrary commands are rejected without invoking cleanup', async () => {
  const control = createRuntimeShutdownControl()
  let calls = 0
  const dispose = await listenRuntimeShutdownControl(control, () => { calls += 1 })
  try {
    for (const command of ['x'.repeat(100), `run ${control.token}\n`, `stop ${control.token}\nextra`, `stop ${control.token}\n\n`]) {
      await new Promise((resolve, reject) => {
        const socket = createConnection(control.path)
        socket.once('connect', () => socket.end(command))
        socket.once('error', reject)
        socket.once('close', resolve)
      })
      assert.equal(calls, 0)
    }
    assert.equal(await requestRuntimeShutdown(control), true)
    assert.equal(calls, 1)
  } finally { dispose() }
})

test('Windows controller requests its own child cleanup and retains legacy force fallback', { skip: process.platform !== 'win32' }, async () => {
  for (const { available, cleanupMs } of [{ available: true, cleanupMs: 0 }, { available: false }, { available: true, cleanupMs: 3200 }]) {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null })
    let environment, stopCalls = 0, fallbackCalls = 0
    const logs = []
    const exit = () => { child.exitCode = 0; child.emit('exit', 0, null) }
    const controller = new DshRuntimeController({
      cliPath: 'C:/fixture/node_modules/@deepseek-ai/dsh/lib/bin.js', cwd: process.cwd(), dshHome: 'C:/fixture/home',
      platform: 'win32', probeReady: async () => {}, logStore: { append: async line => logs.push(line) },
      spawnProcess: (_executable, args, options) => {
        environment = { ...options.env }
        assert.equal(args.join(' ').includes(environment[RUNTIME_SHUTDOWN_CONTROL_ENV]), false)
        return child
      },
      terminateProcessTree: async () => { fallbackCalls += 1; exit() },
    })
    let dispose = () => {}
    try {
      const ready = controller.start()
      child.stdout.write('dsh web: http://127.0.0.1:43125\n')
      child.stdout.write('dsh desktop web: ready\n')
      await ready
      const control = consumeRuntimeShutdownControl(environment)
      assert.ok(control)
      if (available) dispose = await listenRuntimeShutdownControl(control, async () => {
        stopCalls += 1
        if (cleanupMs) await new Promise(resolve => setTimeout(resolve, cleanupMs))
        // A real launcher/wrapper exits after its cleanup acknowledgement.
        setTimeout(exit, 20)
      })
      await controller.stop()
      assert.equal(controller.status.state, 'stopped')
      assert.equal(stopCalls, available ? 1 : 0)
      assert.equal(fallbackCalls, available ? 0 : 1)
      assert.equal(JSON.stringify(logs).includes(control.token), false)
      assert.equal(JSON.stringify(controller.status).includes(control.token), false)
      assert.ok(logs.some(line => line.includes(available ? 'graceful shutdown acknowledged' : 'process-tree fallback')))
    } finally { dispose() }
  }
})

test('Windows controller returns a relocation catalog only after a successful child exit', { skip: process.platform !== 'win32', timeout: 5000 }, async () => {
  const catalog = { version: 1, tags: ['b'.repeat(64)] }
  for (const [code, expected] of [[0, catalog], [9, undefined]]) {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null })
    const exit = code => { child.exitCode = code; child.emit('exit', code, null) }
    let control
    let fallbackCalls = 0
    const controller = new DshRuntimeController({
      cliPath: 'C:/fixture/node_modules/@deepseek-ai/dsh/lib/bin.js', cwd: process.cwd(), dshHome: 'C:/fixture/home',
      platform: 'win32', probeReady: async () => {}, startupTimeoutMs: 2000,
      spawnProcess: (_executable, _args, options) => { control = consumeRuntimeShutdownControl(options.env); return child },
      terminateProcessTree: async () => { fallbackCalls += 1; exit(9) },
    })
    const ready = controller.start()
    child.stdout.write('dsh web: http://127.0.0.1:43125\ndsh desktop web: ready\n')
    await ready
    const { promise: acknowledged, resolve: acknowledge } = Promise.withResolvers()
    const dispose = await listenRuntimeShutdownControl(control, () => assert.fail('controller requested ordinary shutdown'), {
      relocate: async () => catalog,
      onStopped: acknowledge,
    })
    try {
      const result = controller.stop({ captureRelocationCatalog: true })
      await Promise.race([acknowledged, result.then(() => assert.fail('controller stopped before receiving a receipt'))])
      assert.equal(controller.status.state, 'stopping')
      exit(code)
      assert.deepEqual(await result, expected)
      assert.equal(controller.status.state, 'stopped')
      assert.equal(fallbackCalls, 0)
    } finally {
      dispose()
      if (child.exitCode === null) exit(9)
    }
  }
})

test('completed cleanup acknowledges before the child exits despite a surviving interval', async () => {
  const control = createRuntimeShutdownControl()
  const moduleUrl = new URL('../src/runtime-shutdown-control.mjs', import.meta.url).href
  const script = `import { consumeRuntimeShutdownControl, listenRuntimeShutdownControl } from ${JSON.stringify(moduleUrl)};
    await listenRuntimeShutdownControl(consumeRuntimeShutdownControl(), async () => {}, { onStopped: () => process.exit(0) });
    setInterval(() => {}, 1000);
    process.stdout.write('ready');`
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, [RUNTIME_SHUTDOWN_CONTROL_ENV]: JSON.stringify(control) },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  })
  let timer
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })
  try {
    await Promise.race([
      new Promise(resolve => child.stdout.once('data', resolve)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('control fixture startup timeout')), 5000) }),
      exited.then(() => { throw new Error('control fixture exited before readiness') }),
    ])
    clearTimeout(timer)
    assert.equal(await requestRuntimeShutdown(control), true)
    const outcome = await Promise.race([
      exited,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('completed cleanup left the child alive')), 3000) }),
    ])
    assert.deepEqual(outcome, { code: 0, signal: null })
  } finally {
    clearTimeout(timer)
    if (child.exitCode === null) child.kill()
    await exited
  }
})
